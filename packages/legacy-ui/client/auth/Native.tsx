import { ConvexAuthProvider, useAuthActions, type TokenStorage } from '@convex-dev/auth/react'
import { InMemoryStorage } from '@convex-dev/auth/browser'
import { ConvexProvider, useConvexAuth, useMutation, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { One } from 'one'
import { Button, Dialog, SafeArea } from 'one/ui'
import { CloseButton, DesktopWelcome, Layout, mobile, Panel } from './Shell'
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react'
import { authenticationEnabled, mobileCallback } from '../../features'
import { AppLogo } from '../AppLogo'
import { FeedbackForm, type FeedbackApi } from '../feedback/Feedback'
import { Account, AuthForm } from './Form'
import type { MobileHomeProps } from '../welcome/Mobile'
import { deviceKeys, openSession } from './transfer'
import {
  CancelAction,
  parseMobileAuthDeepLink,
  useAppClient,
  useCancel,
  useDialogClose,
  type AuthApi,
  type EmailFlowKind,
  type Mode,
  type Provider,
} from './client'

const useMobileScheme = mobile?.useScheme ?? (() => undefined)

function tokenStorage(): TokenStorage {
  const memory = new InMemoryStorage()
  if (!mobile && One.platform !== 'macos') return memory
  const options = { keychainAccessible: 'whenUnlockedThisDeviceOnly' } as const
  // A host without a working secure store gets a process-only session.
  // Never fall back to a file, preferences, or unencrypted local storage.
  let secureOk = true
  return {
    getItem: async (key) => {
      if (!secureOk) return memory.getItem(key)
      try {
        return await One.SecureStore.getItem(key, options)
      } catch {
        secureOk = false
        return memory.getItem(key)
      }
    },
    setItem: async (key, value) => {
      if (!secureOk) return memory.setItem(key, value)
      try {
        await One.SecureStore.setItem(key, value, options)
      } catch {
        secureOk = false
        await memory.setItem(key, value)
      }
    },
    removeItem: async (key) => {
      if (!secureOk) return memory.removeItem(key)
      try {
        await One.SecureStore.deleteItem(key, options)
      } catch {
        secureOk = false
        await memory.removeItem(key)
      }
    },
  }
}

type SignInProps = {
  api: AuthApi
  loading: boolean
  config?: FunctionReturnType<AuthApi['providers']>
  initialFlow?: { flow: EmailFlowKind; code: string } | null
  onClearInitialFlow?: () => void
}

function MobileSignIn({ api, loading, config, initialFlow, onClearInitialFlow }: SignInProps) {
  const [mode, setMode] = useState<Mode>('sign-in')
  const startGoogle = useMutation(api.startSignInWithGoogle)
  const startApple = useMutation(api.startSignInWithApple)
  const finishGoogle = useMutation(api.completeSignInWithGoogle)
  const finishApple = useMutation(api.completeSignInWithApple)
  const { setSession } = useAuthActions()
  const supported = typeof One.Browser?.openAuthSession === 'function'

  async function signIn(provider: Provider) {
    if (!config?.[provider] || !supported) return
    const start = provider === 'google' ? startGoogle : startApple
    const finish = provider === 'google' ? finishGoogle : finishApple
    const { redirect, state } = await start({ redirectTo: config.mobileReturn })
    const result = await One.Browser.openAuthSession(redirect, mobileCallback)
    if (result.type !== 'success') return
    if (result.url.split('?')[0] !== mobileCallback) throw new Error('Invalid callback')
    const params = new URL(result.url).searchParams
    if (params.get('error') === 'cancelled') return
    const code = params.get('code')
    if (!code) throw new Error('Sign-in failed')
    const response = await finish({ state, code })
    if (response.status !== 'complete') throw new Error('Sign-in expired')
    await setSession(response.tokens)
  }

  return (
    <AuthForm
      api={api}
      mode={mode}
      isNative
      initialFlow={initialFlow}
      onClearInitialFlow={onClearInitialFlow}
      waiting={loading || config === undefined}
      unavailable={config?.enabled === false ? 'Sign-in is unavailable.' : undefined}
      onMode={setMode}
      social={{
        google: supported && !!config?.google,
        apple: supported && !!config?.apple,
        signIn,
      }}
    />
  )
}

type Request = FunctionReturnType<AuthApi['startDesktop']> & { privateKey: CryptoKey; url: string }

function DesktopSignIn({ api, loading, config }: SignInProps) {
  const start = useMutation(api.startDesktop)
  const take = useMutation(api.takeDesktop)
  const refresh = useMutation(api.refreshSession)
  const { setSession } = useAuthActions()
  const [request, setRequest] = useState<Request>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const [copied, setCopied] = useState(false)
  const status = useQuery(api.desktopStatus, request ? { request: request.id } : 'skip')
  const claiming = useRef(false)
  const cancelled = useRef(false)

  function cancel({ id, proof }: Pick<Request, 'id' | 'proof'>) {
    // The local proof is discarded on close. Offline requests expire after five minutes.
    void take({ id, proof, cancel: true }).catch(() => {})
  }

  useCancel((close) => {
    if (claiming.current || status?.approved) return
    cancelled.current = true
    if (request) cancel(request)
    close()
  })

  async function open(url: string) {
    try {
      await One.Linking.open(url)
    } catch {
      setError('Couldn’t open the browser. Copy the link to another browser.')
    }
  }

  async function begin() {
    if (loading || pending || !config?.enabled) return
    setPending(true)
    setError(undefined)
    setCopied(false)
    try {
      const { publicKey, privateKey } = await deviceKeys()
      if (cancelled.current) return
      const device = await start({ publicKey })
      if (cancelled.current) return cancel(device)
      const url = new URL('/device', config.site)
      url.searchParams.set('request', device.id)
      setRequest({ ...device, privateKey, url: url.href })
      await open(url.href)
    } catch {
      setError('Couldn’t start desktop sign-in. Please try again.')
    } finally {
      setPending(false)
    }
  }

  useEffect(() => {
    if (!request || claiming.current || status === undefined) return
    if (status === null) {
      setRequest(undefined)
      setError('This request has ended. Start again to get a new code.')
      return
    }
    if (!status.approved) return
    claiming.current = true
    setPending(true)
    const { id, proof, privateKey } = request
    async function complete() {
      try {
        const approved = await take({ id, proof, cancel: false })
        if (!approved) throw new Error('Expired request')
        const refreshToken = await openSession(privateKey, approved.sealed)
        const session = await refresh({ refreshToken })
        if (session.kind !== 'rotated' || session.tokens.userId !== approved.userId) {
          throw new Error('Invalid session')
        }
        await setSession(session.tokens)
      } catch {
        setRequest(undefined)
        setError('Couldn’t finish signing in. Start a new request.')
      } finally {
        claiming.current = false
        setPending(false)
      }
    }
    void complete()
  }, [status, request, take, refresh, setSession])

  return (
    <div className="auth-body">
      <h2>Sign in on desktop</h2>
      {request ? (
        <>
          <p>
            Enter this code in your browser within five minutes. Only approve a computer you trust.
          </p>
          <strong style={{ fontSize: 28, letterSpacing: 3 }}>{request.code}</strong>
          <Button
            className="auth-primary"
            aria-busy={pending}
            disabled={pending}
            onClick={() => open(request.url)}
          >
            Open browser
          </Button>
          <Button
            className="auth-social"
            disabled={pending}
            onClick={async () => {
              try {
                const success = await One.Clipboard.setString(request.url)
                if (!success) throw new Error('Clipboard unavailable')
                setCopied(true)
              } catch {
                setError('Couldn’t copy the sign-in link.')
              }
            }}
          >
            {copied ? 'Link copied' : 'Copy sign-in link'}
          </Button>
        </>
      ) : (
        <>
          <p>Use your browser here or on another device to sign in.</p>
          <Button
            className="auth-primary"
            disabled={loading || pending || !config?.enabled}
            onClick={begin}
          >
            Continue in browser
          </Button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}

export type PanelProps = {
  open: boolean
  scheme?: string
  dismiss: () => void
  children: ReactNode
}
type HomeOptions = {
  home: ComponentType<MobileHomeProps>
  feedback?: FeedbackApi
  customChrome?: boolean
}

function DesktopFeedback({ api }: { api: FeedbackApi }) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog.Root open={open} onOpenChange={setOpen} presentation="adaptive">
      <Dialog.Trigger
        style={{
          minHeight: 44,
          padding: '10px 18px',
          border: '1px solid var(--app-control)',
          fontWeight: 600,
          borderRadius: 12,
          backgroundColor: 'transparent',
          color: 'var(--app-foreground)',
        }}
      >
        Feedback
      </Dialog.Trigger>
      <Panel open={open} dismiss={() => setOpen(false)}>
        <SafeArea.View
          edges={{ left: 'maximum', right: 'maximum', bottom: 'maximum' }}
          style={{ paddingTop: 16, paddingLeft: 20, paddingRight: 20, paddingBottom: 24 }}
        >
          {open ? <FeedbackForm api={api} onClose={() => setOpen(false)} /> : null}
        </SafeArea.View>
      </Panel>
    </Dialog.Root>
  )
}

function ConnectedHome({ home: Home, api, feedback, customChrome }: HomeOptions & { api: AuthApi }) {
  const { isAuthenticated: signedIn, isLoading: loading } = useConvexAuth()
  const methods = useQuery(api.providers)
  const account = useQuery(api.account, signedIn ? {} : 'skip')
  const site = methods?.site
  const scheme = useMobileScheme()
  const [open, setOpen] = useState(false)
  const [reporting, setReporting] = useState(false)
  const [pendingFlow, setPendingFlow] = useState<{ flow: EmailFlowKind; code: string } | null>(
    null,
  )
  const [mobileSignedIn, setMobileSignedIn] = useState(signedIn)
  const [closingForAuth, setClosingForAuth] = useState(false)
  useEffect(() => {
    if (!mobile) return
    const handleUrl = (url: string | null) => {
      if (!url) return
      const parsed = parseMobileAuthDeepLink(url)
      if (!parsed) return
      setPendingFlow(parsed)
      setOpen(true)
    }
    try {
      void One.Linking?.initialURL?.()
        .then(handleUrl)
        .catch(() => {})
      return One.Linking?.subscribe?.((url) => handleUrl(url))
    } catch {
      return undefined
    }
  }, [])
  useEffect(() => {
    if (!mobile) {
      if (signedIn) setOpen(false)
      return
    }
    if (!signedIn) {
      // Keep the workspace mounted across transient auth refreshes/reconnects;
      // only return to Welcome once auth finishes resolving signed out.
      if (loading) return
      setClosingForAuth(false)
      setMobileSignedIn(false)
      return
    }
    if (open) {
      // Dismiss the native iOS/Android auth sheet before swapping Welcome -> Tabs
      // so Peach never retires root layers while a native modal sheet is presented.
      setClosingForAuth(true)
      setPendingFlow(null)
      setOpen(false)
      return
    }
    if (closingForAuth) {
      const timer = setTimeout(() => {
        setClosingForAuth(false)
        setMobileSignedIn(true)
      }, 220)
      return () => clearTimeout(timer)
    }
    setMobileSignedIn(true)
  }, [signedIn, loading, open, closingForAuth])
  const { action, dismiss } = useDialogClose(() => {
    setReporting(false)
    setPendingFlow(null)
    setOpen(false)
  })
  if (methods?.enabled === false)
    return <OfflineHome home={Home} feedback={feedback} customChrome={customChrome} />
  const showAccount = signedIn && !loading && (!mobile || mobileSignedIn) && !pendingFlow
  const panelContent = open ? (
    <CancelAction.Provider value={action}>
      <SafeArea.View
        edges={{ left: 'maximum', right: 'maximum', bottom: 'maximum' }}
        style={{ paddingTop: 16, paddingLeft: 16, paddingRight: 16, paddingBottom: 24 }}
      >
        <div
          style={{
            position: 'relative',
            display: 'flex',
            width: '100%',
            alignItems: 'center',
            flexDirection: 'column',
            paddingTop: mobile ? 22 : 0,
            marginBottom: 10,
          }}
        >
          <AppLogo />
          <CloseButton onClose={dismiss} scheme={scheme} />
        </div>
        <div style={{ paddingInline: 6 }}>
          {showAccount ? (
            reporting && feedback ? (
              <FeedbackForm api={feedback} onClose={() => setReporting(false)} />
            ) : (
              <Account
                api={api}
                desktop={!mobile}
                onFeedback={!mobile && feedback ? () => setReporting(true) : undefined}
              />
            )
          ) : mobile ? (
            <>
              <MobileSignIn
                api={api}
                loading={loading}
                config={methods}
                initialFlow={pendingFlow}
                onClearInitialFlow={() => setPendingFlow(null)}
              />
              <mobile.Agreement site={site} />
            </>
          ) : (
            <DesktopSignIn api={api} loading={loading} config={methods} />
          )}
        </div>
      </SafeArea.View>
    </CancelAction.Provider>
  ) : null
  if (mobile) {
    return (
      <>
        <mobile.Screen
          api={api}
          home={Home}
          feedback={feedback}
          signedIn={mobileSignedIn}
          authLoading={loading && !open && !closingForAuth}
          userLabel={account?.label}
          paused={open}
          site={site}
          onLogin={() => {
            if (!loading && !closingForAuth) setOpen(true)
          }}
          customChrome={customChrome}
        />
        {open ? (
          <Dialog.Root
            open
            onOpenChange={(next) => {
              if (!next) dismiss()
            }}
            presentation="sheet"
          >
            <Panel open scheme={scheme} dismiss={dismiss}>
              {panelContent}
            </Panel>
          </Dialog.Root>
        ) : null}
      </>
    )
  }
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : dismiss())}
      presentation="adaptive"
    >
      {DesktopWelcome && !signedIn ? (
        <DesktopWelcome onContinue={() => setOpen(true)} paused={open} />
      ) : (
        <Home
          signedIn={signedIn}
          userLabel={account?.label}
          onOpenLogin={() => setOpen(true)}
          onOpenSettings={() => {
            setReporting(false)
            setOpen(true)
          }}
          actions={
            customChrome && signedIn ? undefined : (
              <div style={{ display: 'flex', flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                <Dialog.Trigger
                  style={{
                    minHeight: 36,
                    padding: '0 14px',
                    border: 0,
                    fontSize: 13,
                    fontWeight: 600,
                    borderRadius: 999,
                    backgroundColor: 'var(--app-foreground)',
                    color: 'var(--app-background)',
                  }}
                >
                  {signedIn ? 'Account' : 'Continue'}
                </Dialog.Trigger>
              </div>
            )
          }
        />
      )}
      <Panel open={open} scheme={scheme} dismiss={dismiss}>
        {panelContent}
      </Panel>
    </Dialog.Root>
  )
}

function OfflineHome({ home: Home, feedback, customChrome }: HomeOptions) {
  return mobile ? (
    <mobile.Screen home={Home} feedback={feedback} customChrome={customChrome} />
  ) : (
    <Home actions={feedback ? <DesktopFeedback api={feedback} /> : undefined} />
  )
}

const AccountApi = createContext<AuthApi | null>(null)

export function NativeHome(props: HomeOptions) {
  const api = useContext(AccountApi)
  return api ? <ConnectedHome {...props} api={api} /> : <OfflineHome {...props} />
}

export function NativeLayout({ auth }: { auth: AuthApi }) {
  const client = useAppClient()
  useEffect(() => {
    try {
      if (!One.Updates.isEnabled) return

      // Stage verified updates for the next launch. Offline starts use the installed app.
      const download = () => void One.Updates.fetch().catch(() => {})
      download()
      return One.AppState.subscribe((state) => {
        if (state === 'active') download()
      })
    } catch {
      return undefined
    }
  }, [])

  const [storage] = useState(() => (authenticationEnabled && client ? tokenStorage() : undefined))
  const screen = <Layout />
  if (!client) return screen
  if (!authenticationEnabled) return <ConvexProvider client={client}>{screen}</ConvexProvider>
  return (
    <ConvexAuthProvider client={client} api={auth} storage={storage} ambientSignIns={[]}>
      <AccountApi.Provider value={auth}>{screen}</AccountApi.Provider>
    </ConvexAuthProvider>
  )
}
