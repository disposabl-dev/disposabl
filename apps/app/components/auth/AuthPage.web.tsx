import type { BaseAuthApi, EmailAuthApi, EmailFlowKind, Mode } from '@disposabl/kit/client/auth'
import { AuthAlert } from '@disposabl/kit/client/auth/ui/AccountActions'
import {
  AuthPage as KitAuthPage,
  sanitizeReturnTo as kitSanitizeReturnTo,
  type SignInSectionRenderProps,
} from '@disposabl/kit/client/auth/ui/AuthPage'
import { createReturnToHelpers } from '@disposabl/kit/client/auth/ui/DeviceCodeInput'
import { ConnectedEmailAuthForm, EmailFlowView } from '@disposabl/kit/client/auth/ui/EmailAuthForm'
import { LoadingBox } from '@disposabl/kit/client/auth/ui/shared'
import { usePageParams, useWebAuth, useWebSocialAuth } from '@disposabl/kit/client/auth/web'
import { buttonVariants } from '@disposabl/kit/client/ui'
import { useAction, useConvexAuth } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import { Link, usePathname } from 'one'
import { lazy, Suspense, useEffect, useState } from 'react'
import { api as backendApi } from '../../../../packages/backend/convex/_generated/api'
import { app, authenticationEnabled, paymentsEnabled } from '../../lib/features'
import { settingsErrorMessage } from '../../lib/settingsData'
import { DisposablMark } from '../design/Brand'
import { DELETE_ACCOUNT_DESCRIPTION } from './AccountActions'

const LazyPaymentsPanel = lazy(() => import('../payments/PaymentsPanel'))

export type GetFileAction = FunctionReference<
  'action',
  'public',
  { fileId: string; appId?: string },
  string
>

export const AUTH_RETURN_TO_STORAGE_KEY = 'disposabl.auth.returnTo.v1'

export const STANDARD_AUTH_PATHS = new Set([
  '/login',
  '/signin',
  '/sign-in',
  '/signup',
  '/sign-up',
  '/get-started',
])

const EXTRA_RETURN_TO_PATTERNS = [
  /^\/$/,
  /^\/apps\/[A-Za-z0-9_-]+$/,
  /^\/(?:login|sign-in|signin|sign-up|signup|get-started)\?billing=1$/,
] as const

const EMAIL_FLOWS: Record<string, EmailFlowKind> = {
  '/validate-email': 'validate-email',
  '/reset-password': 'reset-password',
  '/confirm-email-change': 'confirm-email-change',
}

const AUTH_RETURN_TO_STORE = createReturnToHelpers(
  AUTH_RETURN_TO_STORAGE_KEY,
  EXTRA_RETURN_TO_PATTERNS,
)

export const sanitizeReturnTo = (raw: string | null | undefined) =>
  kitSanitizeReturnTo(raw, EXTRA_RETURN_TO_PATTERNS)

export type AuthIntentResolution = {
  returnTo: string | undefined
  returnToStorageKey: string | undefined
  expandBilling: boolean
  storageAction: { kind: 'write'; value: string } | { kind: 'clear' } | { kind: 'none' }
}

export function resolveAuthPageIntent(opts: {
  path: string
  params: URLSearchParams | null
  explicitReturnTo?: string | null
  storedReturnTo?: string
  isAuthenticated: boolean
  isLoading: boolean
  sawSignedOut: boolean
}): AuthIntentResolution {
  const cleanPath = opts.path.replace(/\/+$/, '') || '/'
  const safeExplicit = sanitizeReturnTo(opts.explicitReturnTo)

  if (!STANDARD_AUTH_PATHS.has(cleanPath) || opts.params === null) {
    return {
      returnTo: safeExplicit,
      returnToStorageKey: AUTH_RETURN_TO_STORAGE_KEY,
      expandBilling: false,
      storageAction: { kind: 'none' },
    }
  }

  const isBillingIntent = opts.params.get('billing') === '1'
  const isAccountIntent = opts.params.get('account') === '1'
  const hasRequest = Boolean(opts.params.get('request'))

  if (hasRequest) {
    return {
      returnTo: safeExplicit,
      returnToStorageKey: AUTH_RETURN_TO_STORAGE_KEY,
      expandBilling: false,
      storageAction: { kind: 'none' },
    }
  }

  if (safeExplicit) {
    const currentTarget = isBillingIntent ? `${cleanPath}?billing=1` : cleanPath
    if (safeExplicit === currentTarget) {
      return {
        returnTo: undefined,
        returnToStorageKey: undefined,
        expandBilling: isBillingIntent,
        storageAction: { kind: 'clear' },
      }
    }
    return {
      returnTo: safeExplicit,
      returnToStorageKey: AUTH_RETURN_TO_STORAGE_KEY,
      expandBilling: isBillingIntent,
      storageAction: { kind: 'none' },
    }
  }

  if (isAccountIntent) {
    return {
      returnTo: undefined,
      returnToStorageKey: undefined,
      expandBilling: isBillingIntent,
      storageAction: { kind: 'clear' },
    }
  }

  if (isBillingIntent) {
    if (opts.isAuthenticated && !opts.isLoading) {
      return {
        returnTo: undefined,
        returnToStorageKey: undefined,
        expandBilling: true,
        storageAction: { kind: 'clear' },
      }
    }
    if (!opts.isLoading && !opts.isAuthenticated) {
      return {
        returnTo: undefined,
        returnToStorageKey: undefined,
        expandBilling: true,
        storageAction: { kind: 'write', value: '/login?billing=1' },
      }
    }
    return {
      returnTo: undefined,
      returnToStorageKey: undefined,
      expandBilling: true,
      storageAction: { kind: 'none' },
    }
  }

  const inSignInFlow = opts.sawSignedOut || (!opts.isLoading && !opts.isAuthenticated)
  if (inSignInFlow) {
    const preservedDeepLink =
      opts.storedReturnTo &&
      opts.storedReturnTo !== '/' &&
      !/\?billing=1$/.test(opts.storedReturnTo)
        ? opts.storedReturnTo
        : undefined
    return {
      returnTo: preservedDeepLink ?? '/',
      returnToStorageKey: AUTH_RETURN_TO_STORAGE_KEY,
      expandBilling: false,
      storageAction: { kind: 'none' },
    }
  }

  return {
    returnTo: undefined,
    returnToStorageKey: AUTH_RETURN_TO_STORAGE_KEY,
    expandBilling: false,
    storageAction: { kind: 'none' },
  }
}

function WebSignInSection({ api, mode, onMode, waiting }: SignInSectionRenderProps) {
  const social = useWebSocialAuth(api)
  return (
    <ConnectedEmailAuthForm
      api={api as unknown as EmailAuthApi}
      appName={app.name}
      scheme={app.scheme}
      mode={mode}
      onMode={onMode}
      waiting={waiting || social.waiting}
      unavailable={social.unavailable}
      social={social.social}
    />
  )
}

function DownloadSection({
  api,
  getFile,
  fileId,
  appId,
}: {
  api: BaseAuthApi
  getFile: GetFileAction
  fileId: string
  appId?: string
}) {
  const resolve = useAction(getFile)
  const { isAuthenticated, isLoading } = useConvexAuth()
  const [mode, setMode] = useState<Mode>('sign-in')
  const [state, setState] = useState<'loading' | 'ready' | 'auth_required' | 'failed'>('loading')

  useEffect(() => {
    if (isLoading) return
    if (!isAuthenticated && !appId) return setState('auth_required')
    let active = true
    setState('loading')
    resolve({ fileId, ...(appId && { appId }) }).then(
      (url) => {
        if (active) {
          setState('ready')
          window.location.replace(url)
        }
      },
      (err: unknown) => {
        if (!active) return
        setState(
          !isAuthenticated && /sign in/i.test(settingsErrorMessage(err, ''))
            ? 'auth_required'
            : 'failed',
        )
      },
    )
    return () => {
      active = false
    }
  }, [appId, fileId, isAuthenticated, isLoading, resolve])

  if (state === 'auth_required' && !isLoading && !isAuthenticated) {
    return (
      <div className="flex flex-col gap-4">
        <p className="m-0 text-center text-sm leading-relaxed text-muted-foreground">
          Sign in to download this build.
        </p>
        <WebSignInSection api={api} mode={mode} onMode={setMode} />
      </div>
    )
  }
  if (state === 'loading') return <LoadingBox label="Preparing download" />
  if (state === 'failed') {
    return <AuthAlert>Build unavailable. Check your access or try again.</AuthAlert>
  }
  const retryHref = `/download?file=${encodeURIComponent(fileId)}${appId ? `&app=${encodeURIComponent(appId)}` : ''}`
  return (
    <p role="status" className="m-0 text-center text-sm text-muted-foreground">
      Download started.{' '}
      <a href={retryHref} className="font-medium text-foreground underline underline-offset-2">
        Try again
      </a>
    </p>
  )
}

function AuthPageShell({
  returnTo,
  returnToStorageKey,
  expandBilling = false,
  getFile,
}: {
  returnTo?: string
  returnToStorageKey?: string
  expandBilling?: boolean
  getFile?: GetFileAction
}) {
  return (
    <div data-ph-block="" data-ph-mask="" className="ds-desktop-surface">
      <KitAuthPage
        appName={app.name}
        logo={<DisposablMark size={38} />}
        enabled={authenticationEnabled}
        returnTo={returnTo}
        returnToStorageKey={returnToStorageKey}
        extraReturnToPatterns={EXTRA_RETURN_TO_PATTERNS}
        emailFlows={EMAIL_FLOWS}
        maskIdentity
        payments={
          paymentsEnabled ? (
            <Suspense fallback={null}>
              <LazyPaymentsPanel
                key={expandBilling ? 'expanded' : 'collapsed'}
                defaultExpanded={expandBilling}
              />
            </Suspense>
          ) : undefined
        }
        accountFooter={
          <Link
            href="/"
            className={buttonVariants({ variant: 'default', size: 'lg', className: 'w-full' })}
          >
            Open Studio
          </Link>
        }
        confirmDelete="dialog"
        deleteAccount={backendApi.users.deleteAccount}
        deleteDescription={DELETE_ACCOUNT_DESCRIPTION}
        renderSignInSection={(props) => <WebSignInSection {...props} />}
        renderEmailFlow={({ flow, api, emailCode, onComplete, onRequestNewLink, onBack }) => (
          <EmailFlowView
            appName={app.name}
            scheme={app.scheme}
            flow={flow}
            api={api as unknown as EmailAuthApi}
            emailCode={emailCode}
            onComplete={onComplete}
            onRequestNewLink={onRequestNewLink}
            onBack={onBack}
          />
        )}
        renderExtraRoute={({ path, params, api }) => {
          if (path !== '/download') return null
          const fileId = params?.get('file')
          const downloadAppId = params?.get('app') ?? undefined
          return {
            title: 'Download build',
            showLegalFooter: false,
            body: !params ? (
              <LoadingBox label="Loading" />
            ) : !api || !getFile || !fileId ? (
              <p role="status" className="m-0 text-center text-sm text-muted-foreground">
                Download unavailable.
              </p>
            ) : (
              <DownloadSection
                key={`${fileId}-${downloadAppId ?? ''}`}
                api={api}
                getFile={getFile}
                fileId={fileId}
                appId={downloadAppId}
              />
            ),
          }
        }}
      />
    </div>
  )
}

function ConnectedAuthPage({ returnTo, getFile }: { returnTo?: string; getFile?: GetFileAction }) {
  const path = usePathname()
  const params = usePageParams()
  const { isAuthenticated, isLoading } = useConvexAuth()
  const [sawSignedOut, setSawSignedOut] = useState(false)

  useEffect(() => {
    if (!isLoading && !isAuthenticated) setSawSignedOut(true)
  }, [isAuthenticated, isLoading])

  const storedReturnTo = params !== null ? AUTH_RETURN_TO_STORE.read() : undefined
  const resolution = resolveAuthPageIntent({
    path,
    params,
    explicitReturnTo: returnTo,
    storedReturnTo,
    isAuthenticated,
    isLoading,
    sawSignedOut,
  })
  const storageActionKind = resolution.storageAction.kind
  const storageWriteValue =
    resolution.storageAction.kind === 'write' ? resolution.storageAction.value : undefined

  useEffect(() => {
    if (storageActionKind === 'write' && storageWriteValue) {
      AUTH_RETURN_TO_STORE.write(storageWriteValue)
    } else if (storageActionKind === 'clear') {
      AUTH_RETURN_TO_STORE.write()
    }
  }, [storageActionKind, storageWriteValue])

  return (
    <AuthPageShell
      returnTo={resolution.returnTo}
      returnToStorageKey={resolution.returnToStorageKey}
      expandBilling={resolution.expandBilling}
      getFile={getFile}
    />
  )
}

export function AuthPage({ returnTo, getFile }: { returnTo?: string; getFile?: GetFileAction }) {
  const connection = useWebAuth()
  if (!authenticationEnabled) return null
  if (!connection) {
    return (
      <AuthPageShell
        returnTo={sanitizeReturnTo(returnTo)}
        returnToStorageKey={AUTH_RETURN_TO_STORAGE_KEY}
        getFile={getFile}
      />
    )
  }
  return <ConnectedAuthPage returnTo={returnTo} getFile={getFile} />
}
