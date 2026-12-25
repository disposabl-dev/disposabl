import { useAuthActions } from '@convex-dev/auth/react'
import { useMutation, useQuery } from 'convex/react'
import {
  One,
  platform,
  SchemeProvider,
  Slot,
  useUserScheme,
  useWindowSize,
  getUserScheme,
  setUserScheme,
} from 'one'
import { AlertDialog, Button, Menu, SafeArea, Scroll, Sheet, Switch } from 'one/ui'
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { api as backendApi } from '../../../backend/convex/_generated/api'
import { paymentsEnabled } from '../../features'
import type { AuthApi } from '../auth/client'
import { FeedbackForm, type FeedbackApi } from '../feedback/Feedback'
import { StorePanel, StoreSession, useStorePaymentStatus } from '../payments/Payments'
import { plans, topups } from '../../payments'
import { AppLogo } from '../AppLogo'
import { store } from '../payments/Store'
import { ModalClose } from '../ui'
import {
  getMobileSettingsItem,
  subscribeMobileSettingsItem,
  type MobileSettingsExtraItem,
} from './mobileSettingsRegistry'
import { Welcome } from './Welcome'

function useMobileSettingsExtraItem(): MobileSettingsExtraItem | null {
  const [item, setItem] = useState<MobileSettingsExtraItem | null>(() => getMobileSettingsItem())
  useEffect(() => {
    const sync = () => setItem(getMobileSettingsItem())
    sync()
    return subscribeMobileSettingsItem(sync)
  }, [])
  return item
}

export type MobileHomeProps = {
  actions?: ReactNode
  onOpenSettings?: () => void
  onOpenLogin?: () => void
  onOpenPlans?: () => void
  signedIn?: boolean
  userLabel?: string
  scheme?: 'light' | 'dark'
}

type Props = {
  home: ComponentType<MobileHomeProps>
  api?: AuthApi
  feedback?: FeedbackApi
  site?: string
  signedIn?: boolean
  authLoading?: boolean
  userLabel?: string
  paused?: boolean
  onLogin?: () => void
  customChrome?: boolean
}

export function Layout() {
  useEffect(() => {
    // Apply the stored appearance to the system sheet on cold launch.
    // Some Android emulators / devices omit the native appearance service.
    try {
      setUserScheme(getUserScheme().setting)
    } catch {}
  }, [])
  return (
    <SchemeProvider>
      <Slot />
    </SchemeProvider>
  )
}

const paths = {
  person: 'M17 8a5 5 0 1 1-10 0 5 5 0 1 1 10 0M3 22a9 7 0 0 1 18 0',
  gear: 'm10 2-.6 2.5-2 .9L5 4.1 2.7 7l1.5 2-.6 2.2L1.5 12l.7 3.6 2.5.2 1.4 1.8-.6 2.5L9 21.7l1.5-1.9h3l1.5 1.9 3.5-1.6-.6-2.5 1.4-1.8 2.5-.2.7-3.6-2.1-.8-.6-2.2 1.5-2L19 4.1l-2.4 1.3-2-.9L14 2zM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 7v.3m-2 4h2v5m-2 0h4',
  close: 'M4 4l16 16M4 20 20 4',
  moon: 'M21 14A9.7 9.7 0 0 1 10 3a9.5 9.5 0 1 0 11 11',
  globe:
    'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M2 12h20M5 5h14M5 19h14',
  haptics: 'M2 11v2m4-6v10m4-14v18m4-14v10m4-12v14m4-8v2',
  logout: 'M11 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h6m-1-9h11m-5-5 5 5-5 5',
  star: 'm12 2 2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L12 2l7.4-2.6z',
  eye: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Zm10-2.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z',
  eyeOff:
    'M3 3l18 18M10.6 10.6a2.5 2.5 0 0 0 3.5 3.5M9.9 5.2A10.7 10.7 0 0 1 12 5c6.5 0 10 7 10 7a17.5 17.5 0 0 1-3.2 4.1M6.6 6.6C3.9 8.4 2 12 2 12s3.5 7 10 7a10.4 10.4 0 0 0 5.4-1.6',
  trash: 'M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m2 0-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6',
  chevronRight: 'm9 6 6 6-6 6',
  chevronDown: 'm6 9 6 6 6-6',
  doc: 'M7 3h7l5 5v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm7 0v5h5',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4',
  copy: 'M9 9h11v11H9zM5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
  credit: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4.5v9m2.6-6.8c0-1-1.1-1.7-2.6-1.7s-2.6.7-2.6 1.7c0 2.2 5.2 1.1 5.2 3.4 0 1-1.1 1.8-2.6 1.8s-2.6-.7-2.6-1.8',
}
function Icon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  )
}

function maskIdentity(raw: string): string {
  const trimmed = raw.trim()
  const at = trimmed.indexOf('@')
  if (at > 0) {
    return `${trimmed[0]}••••${trimmed.slice(at)}`
  }
  return trimmed.length <= 2 ? '••••' : `${trimmed.slice(0, 2)}••••`
}

const terms = '/legal/terms-of-use'
const privacy = '/legal/privacy'
function useLegal() {
  const [failed, setFailed] = useState(false)
  const legal = (site: string, path: string) => {
    setFailed(false)
    void One.Linking.open(new URL(path, site).href).catch(() => setFailed(true))
  }
  return { legal, error: failed && <span role="alert">Couldn’t open the browser.</span> }
}

function Agreement({ site }: { site?: string }) {
  const { legal, error } = useLegal()
  return (
    <div className="mobile-agreement">
      {error}
      <span>By continuing, you agree to our</span>
      <div className="mobile-inline">
        <Button disabled={!site} onClick={() => site && legal(site, privacy)}>
          Privacy Policy
        </Button>
        <span>and</span>
        <Button disabled={!site} onClick={() => site && legal(site, terms)}>
          Terms of Use
        </Button>
      </div>
    </div>
  )
}

function readAppInfo(): { version?: string; build?: string; name?: string } {
  try {
    return {
      version: One.AppInfo.version,
      build: One.AppInfo.build,
      name: One.AppInfo.name,
    }
  } catch {
    return { name: 'App' }
  }
}

function usePreference(key: string, fallback: string) {
  const [value, set] = useState(() => {
    try {
      return One.Storage.getItem(key) ?? fallback
    } catch {
      return fallback
    }
  })
  return [
    value,
    (next: string) => {
      try {
        One.Storage.setItem(key, next)
      } catch {
        // Ignore storage write when host simulator omits OneSDK storage
      }
      set(next)
    },
  ] as const
}

function Picker({
  label,
  icon,
  items,
  value,
  select,
}: {
  label: string
  icon?: keyof typeof paths
  items: readonly string[]
  value: string
  select: (value: string) => void
}) {
  return (
    <Menu.Root>
      <Menu.Trigger className="settings-row" aria-label={label + ', ' + value}>
        {icon ? <Icon name={icon} /> : null}
        <span className="settings-label">{label}</span>
        <span className="settings-value">
          <span>{value}</span>
          <Icon name="chevronDown" size={14} />
        </span>
      </Menu.Trigger>
      <Menu.Popup align="end">
        <Menu.RadioGroup value={value} onValueChange={select}>
          {items.map((item) => (
            <Menu.RadioItem key={item} value={item}>
              {item}
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </Menu.Popup>
    </Menu.Root>
  )
}

function Profile({
  api,
  signedIn,
  es,
  haptics,
  open,
}: {
  api: AuthApi
  signedIn?: boolean
  es: boolean
  haptics: boolean
  open: () => void
}) {
  const account = useQuery(api.account, signedIn ? {} : 'skip')
  const [revealIdentity, setRevealIdentity] = useState(false)
  const label = signedIn
    ? (account?.label ?? (es ? 'Cuenta' : 'Account'))
    : es
      ? 'Registrarse / Iniciar sesión'
      : 'Sign up / Sign in'
  const masked = signedIn && account?.label && !revealIdentity
  const visibleLabel = masked && account?.label ? maskIdentity(account.label) : label
  return (
    <div className="settings-profile-wrap">
      <Button
        className="settings-profile"
        aria-label={masked ? 'Account' : label}
        onClick={open}
      >
        <div className="settings-avatar" aria-hidden="true">
          {account && revealIdentity ? (
            <strong>{account.label.slice(0, 2).toUpperCase()}</strong>
          ) : (
            <Icon name="person" size={24} />
          )}
        </div>
        <div
          style={{
            flex: 1,
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
            textAlign: 'left',
          }}
        >
          <strong
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {visibleLabel}
          </strong>
        </div>
        <Icon name="chevronRight" size={16} />
      </Button>
      {signedIn && account?.label ? (
        <Button
          className="settings-privacy-btn"
          aria-label={revealIdentity ? 'Hide email' : 'Reveal email'}
          aria-pressed={revealIdentity}
          onClick={() => {
            if (haptics) One.Haptics.selection()
            setRevealIdentity((v) => !v)
          }}
        >
          <Icon name={revealIdentity ? 'eyeOff' : 'eye'} size={18} />
        </Button>
      ) : null}
    </div>
  )
}

function SignOut({ es, close }: { es: boolean; close: () => void }) {
  const { signOut } = useAuthActions()
  const [status, setStatus] = useState<'idle' | 'pending' | 'failed'>('idle')
  return (
    <Button
      className="settings-row settings-exit"
      disabled={status === 'pending'}
      onClick={() => {
        setStatus('pending')
        void signOut().then(close, () => setStatus('failed'))
      }}
    >
      <Icon name="logout" />
      <span className="settings-label">
        {status === 'failed'
          ? es
            ? 'Reintentar'
            : 'Retry sign out'
          : es
            ? 'Cerrar sesión'
            : 'Sign out'}
      </span>
    </Button>
  )
}

function DeleteAccount({
  es,
  haptics,
  close,
}: {
  es: boolean
  haptics: boolean
  close: () => void
}) {
  const { signOut } = useAuthActions()
  const deleteAccount = useMutation(backendApi.v2.users.deleteAccount)
  const [confirming, setConfirming] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function remove() {
    if (pending) return
    setPending(true)
    setError('')
    try {
      await deleteAccount({})
      setConfirming(false)
      await new Promise((resolve) => setTimeout(resolve, 120))
      await signOut().catch(() => {})
      close()
    } catch {
      if (haptics) One.Haptics.notification('error')
      setError(es ? 'No se pudo eliminar la cuenta.' : 'Couldn’t delete your account. Try again.')
      setPending(false)
    }
  }

  return (
    <AlertDialog.Root
      open={confirming}
      onOpenChange={(next) => {
        if (!pending) {
          setConfirming(next)
          if (!next) setError('')
        }
      }}
    >
      <Button
        className="settings-row"
        style={{ color: 'light-dark(#b91c2e, #ff6b7a)' }}
        onClick={() => {
          if (haptics) One.Haptics.notification('warning')
          setConfirming(true)
        }}
      >
        <Icon name="trash" />
        <span className="settings-label">{es ? 'Eliminar cuenta' : 'Delete account'}</span>
      </Button>
      <AlertDialog.Viewport className="settings-alert-viewport">
        <AlertDialog.Backdrop forceRender className="settings-alert-backdrop" />
        <AlertDialog.Popup className="settings-alert-popup">
          <AlertDialog.Title style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
            {es ? '¿Eliminar cuenta?' : 'Delete account?'}
          </AlertDialog.Title>
          <AlertDialog.Description
            style={{ margin: 0, fontSize: 14, lineHeight: 1.5, opacity: 0.78 }}
          >
            {es
              ? 'Se eliminarán permanentemente tu cuenta, registros de apps e historial de chat. Cancela cualquier suscripción activa en los ajustes de tu tienda.'
              : 'This permanently deletes your account, app records, and chat history. Cancel any active store subscription in your store account settings.'}
          </AlertDialog.Description>
          {error ? (
            <span role="alert" style={{ color: 'light-dark(#b91c2e, #ff6b7a)', fontSize: 13 }}>
              {error}
            </span>
          ) : null}
          <div style={{ display: 'flex', gap: 10, paddingTop: 4 }}>
            <AlertDialog.Close
              cancel
              className="payment-ghost"
              disabled={pending}
              style={{ flex: 1, minHeight: 44 }}
            >
              {es ? 'Cancelar' : 'Cancel'}
            </AlertDialog.Close>
            <Button
              className="payment-buy"
              disabled={pending}
              onClick={() => void remove()}
              style={{
                flex: 1,
                minHeight: 44,
                backgroundColor: 'light-dark(#b91c2e, #ff6b7a)',
                color: 'light-dark(#ffffff, #190709)',
              }}
            >
              {pending ? (es ? 'Eliminando…' : 'Deleting…') : es ? 'Eliminar' : 'Delete'}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Viewport>
    </AlertDialog.Root>
  )
}

function BillingRow({ onOpen }: { es?: boolean; onOpen: () => void }) {
  const status = useStorePaymentStatus()
  const activePlan = plans.find((p) => p.id === status?.plan) ?? null
  const summary = status
    ? `${activePlan ? `${activePlan.name} · ` : ''}${Math.floor(status.credits).toLocaleString()} cr`
    : 'Manage'
  return (
    <Button className="settings-row" onClick={onOpen}>
      <Icon name="credit" />
      <span className="settings-label">Plans & credits</span>
      <span className="settings-value">
        <span>{summary}</span>
        <Icon name="chevronRight" size={14} />
      </span>
    </Button>
  )
}

function MobileScreen({
  home: Home,
  api,
  feedback: feedbackApi,
  site,
  signedIn,
  authLoading,
  userLabel,
  paused,
  onLogin,
  customChrome,
}: Props) {
  const { setting, set, value: scheme } = useUserScheme()
  const { legal, error } = useLegal()
  const [feedback, setFeedback] = usePreference('haptics', 'on')
  const [settings, setSettings] = useState(false)
  const [plansOpen, setPlansOpen] = useState(false)
  const { height: winHeight } = useWindowSize()
  const [reporting, setReporting] = useState(false)
  const extraSettingsItem = useMobileSettingsExtraItem()
  const es = false
  const haptics = feedback === 'on'
  const accent = scheme === 'light' ? '#be2e21' : '#ff6b57'
  const iosSheetStyle =
    platform === 'ios' && winHeight > 0
      ? { '--accent': accent, minHeight: Math.round(winHeight * 0.92) }
      : { '--accent': accent }
  const { version, build, name: appName } = readAppInfo()
  const versionText = version
    ? 'v' + version + (build ? ' (' + build + ')' : '')
    : (appName ?? 'App')
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearPending = () => {
    if (pendingTimer.current !== null) {
      clearTimeout(pendingTimer.current)
      pendingTimer.current = null
    }
  }
  useEffect(() => clearPending, [])
  const closeSettings = () => {
    setSettings(false)
    setReporting(false)
  }
  const afterSheetClose = (action: () => void) => {
    clearPending()
    setSettings(false)
    setPlansOpen(false)
    setReporting(false)
    pendingTimer.current = setTimeout(() => {
      pendingTimer.current = null
      action()
    }, 120)
  }
  const login = () => {
    if (!onLogin) {
      closeSettings()
      setPlansOpen(false)
      return
    }
    afterSheetClose(onLogin)
  }
  useEffect(() => {
    if (signedIn) {
      clearPending()
      setSettings(false)
      setReporting(false)
    }
  }, [signedIn])
  if (onLogin && !signedIn) {
    if (authLoading) {
      return (
        <SafeArea.View
          className={'mobile-shell mobile-' + scheme}
          style={{
            '--accent': accent,
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <AppLogo size={40} />
        </SafeArea.View>
      )
    }
    return <Welcome onContinue={onLogin} paused={paused} haptics={haptics} />
  }
  const openSettings = () => {
    clearPending()
    if (haptics) One.Haptics.selection()
    setSettings(true)
  }
  const openPlans = () => {
    clearPending()
    if (haptics) One.Haptics.selection()
    setPlansOpen(true)
  }

  const plansSheet = plansOpen ? (
    <Sheet.Root open onOpenChange={setPlansOpen} snapPoints={[0.92]}>
      <Sheet.Viewport>
        <Sheet.Backdrop />
        <Sheet.Popup className={'settings-sheet mobile-' + scheme} style={iosSheetStyle}>
          <SafeArea.View edges={['left', 'right', 'bottom']} style={{ flex: 1 }}>
            <header className="settings-header">
              <ModalClose onClose={() => setPlansOpen(false)} label="Close" />
              <strong>Plans & credits</strong>
              <span style={{ width: 44 }} aria-hidden="true" />
            </header>
            <Scroll style={{ flex: 1 }}>
              <div className="settings-content">
                {signedIn && paymentsEnabled ? (
                  <StorePanel />
                ) : (
                  <div className="payments">
                    <div className="payment-grid">
                      {plans.map((plan, index) => {
                        const isTopTier = index === plans.length - 1 && plans.length > 1
                        return (
                          <div
                            key={plan.id}
                            className={`payment-tier-card${isTopTier ? ' is-featured' : ''}`}
                          >
                            <div className="payment-tier-head">
                              <div className="payment-tier-name-row">
                                <AppLogo size={17} />
                                <strong>{plan.name}</strong>
                              </div>
                              <div className="payment-price">{`$${plan.dollars}/mo`}</div>
                            </div>
                            <div className="payment-caption">{plan.tagline}</div>
                          </div>
                        )
                      })}
                    </div>
                    {topups.map((topup) => (
                      <div key={topup.id} className="payment-topup-card">
                        <div className="payment-label">
                          <div className="payment-tier-name-row">
                            <strong>{`${topup.credits.toLocaleString()} ${topup.name}`}</strong>
                            <span className="payment-tag">Once</span>
                          </div>
                          <span className="payment-caption">{topup.tagline}</span>
                        </div>
                        <div className="payment-price">{`$${topup.dollars}`}</div>
                      </div>
                    ))}
                    {onLogin ? (
                      <Button className="payment-buy payment-buy-coral" onClick={login}>
                        {es ? 'Inicia sesión para suscribirte' : 'Sign in to subscribe or top up'}
                      </Button>
                    ) : (
                      <div
                        className="payment-caption"
                        style={{ textAlign: 'center', paddingTop: 4 }}
                      >
                        {es
                          ? 'Inicia sesión con tu cuenta para suscribirte o recargar créditos.'
                          : 'Sign in with your Disposabl account to subscribe or top up credits.'}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </Scroll>
          </SafeArea.View>
        </Sheet.Popup>
      </Sheet.Viewport>
    </Sheet.Root>
  ) : null

  const settingsSheet = settings ? (
    <Sheet.Root
      open
      onOpenChange={(next) => {
        if (!next) closeSettings()
      }}
      snapPoints={[0.93]}
    >
      <Sheet.Viewport>
        <Sheet.Backdrop />
        <Sheet.Popup className={'settings-sheet mobile-' + scheme} style={iosSheetStyle}>
          <SafeArea.View edges={['left', 'right', 'bottom']} style={{ flex: 1 }}>
            <header className="settings-header">
              <ModalClose onClose={() => setSettings(false)} label="Close" />
              <strong>Settings</strong>
              <Menu.Root>
                <Menu.Trigger className="mobile-circle" aria-label="Info">
                  <Icon name="info" size={20} />
                </Menu.Trigger>
                <Menu.Popup align="end">
                  {site && (
                    <Menu.Item onClick={() => legal(site, terms)}>
                      <Menu.ItemIcon ios={{ name: 'doc.text' }}>
                        <Icon name="doc" size={16} />
                      </Menu.ItemIcon>
                      Terms of use
                    </Menu.Item>
                  )}
                  {site && (
                    <Menu.Item onClick={() => legal(site, privacy)}>
                      <Menu.ItemIcon ios={{ name: 'lock' }}>
                        <Icon name="lock" size={16} />
                      </Menu.ItemIcon>
                      Privacy policy
                    </Menu.Item>
                  )}
                  {feedbackApi && (
                    <Menu.Item onClick={() => setReporting(true)}>
                      <Menu.ItemIcon ios={{ name: 'exclamationmark.bubble' }}>
                        <Icon name="info" size={16} />
                      </Menu.ItemIcon>
                      Report issue
                    </Menu.Item>
                  )}
                  <Menu.Item
                    onClick={() => void One.Clipboard.setString(versionText).catch(() => {})}
                  >
                    <Menu.ItemIcon ios={{ name: 'doc.on.doc' }}>
                      <Icon name="copy" size={16} />
                    </Menu.ItemIcon>
                    {versionText}
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Root>
            </header>
            <Scroll style={{ flex: 1 }}>
              <div className="settings-content">
                {reporting && feedbackApi ? (
                  <FeedbackForm api={feedbackApi} onClose={() => setReporting(false)} />
                ) : (
                  <>
                    {error}
                    {api && onLogin && (
                      <Profile
                        api={api}
                        signedIn={signedIn}
                        es={es}
                        haptics={haptics}
                        open={login}
                      />
                    )}
                    {paymentsEnabled && signedIn ? (
                      <div className="settings-group">
                        <BillingRow
                          es={es}
                          onOpen={() => afterSheetClose(() => setPlansOpen(true))}
                        />
                        {extraSettingsItem ? (
                          <Button
                            className="settings-row"
                            onClick={() => afterSheetClose(extraSettingsItem.onOpen)}
                          >
                            <Icon name="gear" />
                            <span className="settings-label">{extraSettingsItem.label}</span>
                            <span className="settings-value">
                              {extraSettingsItem.summary ? (
                                <span>{extraSettingsItem.summary}</span>
                              ) : null}
                              <Icon name="chevronRight" size={14} />
                            </span>
                          </Button>
                        ) : null}
                      </div>
                    ) : signedIn && extraSettingsItem ? (
                      <div className="settings-group">
                        <Button
                          className="settings-row"
                          onClick={() => afterSheetClose(extraSettingsItem.onOpen)}
                        >
                          <Icon name="gear" />
                          <span className="settings-label">{extraSettingsItem.label}</span>
                          <span className="settings-value">
                            {extraSettingsItem.summary ? (
                              <span>{extraSettingsItem.summary}</span>
                            ) : null}
                            <Icon name="chevronRight" size={14} />
                          </span>
                        </Button>
                      </div>
                    ) : null}
                    <div className="settings-group">
                      <Picker
                        icon="moon"
                        label="Appearance"
                        items={['System', 'Light', 'Dark']}
                        value={setting[0]!.toUpperCase() + setting.slice(1)}
                        select={(value) => {
                          try {
                            set(value === 'Light' ? 'light' : value === 'Dark' ? 'dark' : 'system')
                          } catch {}
                        }}
                      />
                      <div className="settings-row">
                        <Icon name="haptics" />
                        <span className="settings-label">Haptic feedback</span>
                        <Switch.Root
                          style={{ accentColor: accent }}
                          aria-label="Haptic feedback"
                          checked={haptics}
                          onCheckedChange={(next) => {
                            setFeedback(next ? 'on' : 'off')
                            if (next) One.Haptics.selection()
                          }}
                        >
                          <Switch.Thumb />
                        </Switch.Root>
                      </div>
                    </div>
                    {signedIn && (
                      <div className="settings-group">
                        <SignOut es={es} close={closeSettings} />
                        <DeleteAccount es={es} haptics={haptics} close={closeSettings} />
                      </div>
                    )}
                  </>
                )}
              </div>
            </Scroll>
          </SafeArea.View>
        </Sheet.Popup>
      </Sheet.Viewport>
    </Sheet.Root>
  ) : null

  const body = customChrome ? (
    <div
      aria-hidden={paused}
      className={'mobile-shell mobile-shell-custom mobile-' + scheme}
      style={{ '--accent': accent, overflow: 'hidden' }}
    >
      <Home
        onOpenSettings={openSettings}
        onOpenLogin={onLogin}
        onOpenPlans={paymentsEnabled ? openPlans : undefined}
        signedIn={signedIn}
        userLabel={userLabel}
        scheme={scheme}
      />
      {settingsSheet}
      {plansSheet}
    </div>
  ) : (
    <SafeArea.View
      aria-hidden={paused}
      className={'mobile-shell mobile-' + scheme}
      style={{ '--accent': accent, paddingTop: 6, paddingBottom: 6 }}
    >
      <header className="mobile-heading">
        <h1>{es ? 'Inicio' : 'Home'}</h1>
        <Button
          className="mobile-circle"
          aria-label={es ? 'Ajustes' : 'Settings'}
          onClick={openSettings}
        >
          <Icon name="gear" size={27} />
        </Button>
      </header>
      <Home
        onOpenSettings={openSettings}
        onOpenLogin={onLogin}
        onOpenPlans={paymentsEnabled ? openPlans : undefined}
        signedIn={signedIn}
        userLabel={userLabel}
        scheme={scheme}
      />
      {settingsSheet}
      {plansSheet}
    </SafeArea.View>
  )

  if (paymentsEnabled && signedIn && store) {
    return (
      <StoreSession store={store} es={es} visible={settings || plansOpen} site={site}>
        {body}
      </StoreSession>
    )
  }
  return body
}

export const mobile = {
  Screen: MobileScreen,
  Agreement,
  useScheme: () => useUserScheme().value,
}
