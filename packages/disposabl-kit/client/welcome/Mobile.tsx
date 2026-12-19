import { useAuthActions } from '@convex-dev/auth/react'
import { useQuery } from 'convex/react'
import { One, SchemeProvider, Slot, useUserScheme, getUserScheme, setUserScheme } from 'one'
import { Button, Menu, SafeArea, Scroll, Sheet, Switch } from 'one/ui'
import { useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { billingEnabled } from '../../features'
import type { AuthApi } from '../auth/client'
import { FeedbackForm, type FeedbackApi } from '../feedback/Feedback'
import { Welcome } from './Welcome'

export type MobileHomeProps = {
  actions?: ReactNode
  onOpenSettings?: () => void
  onOpenLogin?: () => void
  signedIn?: boolean
  scheme?: 'light' | 'dark'
}

type Props = {
  home: ComponentType<MobileHomeProps>
  api?: AuthApi
  feedback?: FeedbackApi
  site?: string
  signedIn?: boolean
  paused?: boolean
  onLogin?: () => void
  customChrome?: boolean
}

export function Layout() {
  useEffect(() => {
    // Apply the stored appearance to the system sheet on cold launch.
    setUserScheme(getUserScheme().setting)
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
    'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M16 12a4 10 0 1 1-8 0 4 10 0 1 1 8 0M2 12h20M5 5h14M5 19h14',
  haptics: 'M2 11v2m4-6v10m4-14v18m4-14v10m4-12v14m4-8v2',
  logout: 'M11 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h6m-1-9h11m-5-5 5 5-5 5',
  star: 'm12 2 2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6z',
  restore: 'M12 2l4 4-4 4m4-4h-5a8 8 0 1 0 9 9',
  bug: 'M8 9h8m-8 4h8m-4-9a3 3 0 0 1 3 3v1h2a2 2 0 0 1 2 2v5a5 5 0 0 1-10 0v-5a2 2 0 0 1 2-2h2V7a3 3 0 0 1 3-3',
}
function Icon({ name, size = 19 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  )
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

function usePreference(key: string, fallback: string) {
  const [value, set] = useState(() => One.Storage.getItem(key) ?? fallback)
  return [
    value,
    (next: string) => {
      One.Storage.setItem(key, next)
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
        {icon ? <Icon name={icon} /> : <span className="accent-dot" />}
        <span className="settings-label">{label}</span>
        <span className="accent-text">{value} ⌵</span>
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
  open,
}: {
  api: AuthApi
  signedIn?: boolean
  es: boolean
  open: () => void
}) {
  const account = useQuery(api.account, signedIn ? {} : 'skip')
  const label = signedIn
    ? (account?.label ?? (es ? 'Cuenta' : 'Account'))
    : es
      ? 'Registrarse / Iniciar sesión'
      : 'Sign up / Sign in'
  return (
    <Button className="settings-profile" aria-label={label} onClick={open}>
      <div className="settings-avatar" aria-hidden="true">
        {account ? (
          <strong>{account.label.slice(0, 2).toUpperCase()}</strong>
        ) : (
          <Icon name="person" size={30} />
        )}
      </div>
      <strong className="settings-label">{label}</strong>
      <span aria-hidden="true">›</span>
    </Button>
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
      <strong>
        {status === 'failed'
          ? es
            ? 'Reintentar'
            : 'Retry sign out'
          : es
            ? 'Cerrar sesión'
            : 'Sign out'}
      </strong>
    </Button>
  )
}

function Purchases({ es }: { es: boolean }) {
  const [plan, setPlan] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [pending, setPending] = useState(false)
  async function read(restore = false) {
    setPending(true)
    setNotice(undefined)
    try {
      if (restore) await One.Purchases.sync()
      const owned = await One.Purchases.getCurrentEntitlements()
      setPlan(owned.find((item) => item.productType === 'autoRenewable')?.productId)
      if (restore)
        setNotice(
          owned.length
            ? es
              ? 'Compras restauradas'
              : 'Purchases restored'
            : es
              ? 'No hay compras'
              : 'No purchases to restore',
        )
    } catch {
      if (restore) setNotice(es ? 'No se pudo restaurar' : 'Couldn’t restore purchases')
    } finally {
      setPending(false)
    }
  }
  useEffect(() => {
    void read()
  }, [])
  return (
    <div className="settings-group">
      <Button
        className="settings-row"
        disabled={pending}
        onClick={() =>
          void One.Purchases.showManageSubscriptions().then(
            () => read(),
            () => setNotice(es ? 'No disponible' : 'Subscriptions unavailable'),
          )
        }
      >
        <Icon name="star" />
        <span className="settings-label">{es ? 'Suscripción' : 'Subscription'}</span>
        <span>{plan ?? (es ? 'Gratis' : 'Free')} ›</span>
      </Button>
      <Button className="settings-row" disabled={pending} onClick={() => void read(true)}>
        <Icon name="restore" />
        <span>{es ? 'Restaurar compras' : 'Restore purchases'}</span>
      </Button>
      {notice && (
        <span role="status" className="settings-row">
          {notice}
        </span>
      )}
    </div>
  )
}

const colors = { Coral: '#ff4549', Blue: '#358aff', Violet: '#aa73ff' }
const languages = ['System', 'English', 'Español']

function MobileScreen({
  home: Home,
  api,
  feedback: feedbackApi,
  site,
  signedIn,
  paused,
  onLogin,
  customChrome,
}: Props) {
  const { setting, set, value: scheme } = useUserScheme()
  const { legal, error } = useLegal()
  const locale = Intl.DateTimeFormat().resolvedOptions().locale
  const [language, setLanguage] = usePreference('language', 'System')
  const [color, setColor] = usePreference('accent', 'Coral')
  const [feedback, setFeedback] = usePreference('haptics', 'on')
  const [guest, setGuest] = useState(false)
  const [settings, setSettings] = useState(false)
  const [reporting, setReporting] = useState(false)
  const es = language === 'Español' || (language === 'System' && locale.startsWith('es'))
  const haptics = feedback === 'on'
  const accent =
    scheme === 'light' && color === 'Coral'
      ? '#c32a32'
      : (colors[color as keyof typeof colors] ?? colors.Coral)
  const { version, build } = One.AppInfo
  const versionText = version
    ? 'v' + version + (build ? ' (' + build + ')' : '')
    : (One.AppInfo.name ?? 'App')
  const login = () => {
    setSettings(false)
    onLogin?.()
  }
  const explore = () => setGuest(true)
  useEffect(() => {
    if (signedIn) {
      setGuest(false)
      setSettings(false)
    }
  }, [signedIn])
  if (onLogin && !guest && !signedIn)
    return (
      <Welcome
        onContinue={onLogin}
        onExplore={explore}
        paused={paused}
        spanish={es}
        language={setLanguage}
        haptics={haptics}
      />
    )
  const openSettings = () => {
    if (haptics) One.Haptics.selection()
    setSettings(true)
  }
  const settingsSheet = (
    <Sheet.Root
      open={settings}
      onOpenChange={(next) => {
        setSettings(next)
        if (!next) setReporting(false)
      }}
      snapPoints={[0.93]}
    >
      <Sheet.Viewport>
        <Sheet.Backdrop />
        <Sheet.Popup className={'settings-sheet mobile-' + scheme} style={{ '--accent': accent }}>
          <SafeArea.View edges={['left', 'right', 'bottom']} style={{ flex: 1 }}>
            <header className="settings-header">
              <Sheet.Close className="mobile-circle" aria-label={es ? 'Cerrar' : 'Close'}>
                <Icon name="close" size={25} />
              </Sheet.Close>
              <strong>{es ? 'Ajustes' : 'Settings'}</strong>
              <Menu.Root>
                <Menu.Trigger className="mobile-circle" aria-label={es ? 'Información' : 'Info'}>
                  <Icon name="info" size={27} />
                </Menu.Trigger>
                <Menu.Popup align="end">
                  {site && (
                    <Menu.Item onClick={() => legal(site, terms)}>
                      <Menu.ItemIcon ios={{ name: 'doc.text' }} />
                      {es ? 'Términos de uso' : 'Terms of use'}
                    </Menu.Item>
                  )}
                  {site && (
                    <Menu.Item onClick={() => legal(site, privacy)}>
                      <Menu.ItemIcon ios={{ name: 'lock' }} />
                      {es ? 'Privacidad' : 'Privacy policy'}
                    </Menu.Item>
                  )}
                  <Menu.Item
                    onClick={() => void One.Clipboard.setString(versionText).catch(() => {})}
                  >
                    <Menu.ItemIcon ios={{ name: 'doc.on.doc' }} />
                    {versionText}
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Root>
            </header>
            <Scroll style={{ flex: 1 }}>
              {settings ? (
                <div className="settings-content">
                  {reporting && feedbackApi ? (
                    <FeedbackForm api={feedbackApi} onClose={() => setReporting(false)} />
                  ) : (
                    <>
                      {error}
                      {api && onLogin && (
                        <Profile api={api} signedIn={signedIn} es={es} open={login} />
                      )}
                      {billingEnabled && One.platform === 'ios' && <Purchases es={es} />}
                      <div className="settings-group">
                        <Picker
                          icon="moon"
                          label={es ? 'Apariencia' : 'Appearance'}
                          items={['System', 'Light', 'Dark']}
                          value={setting[0]!.toUpperCase() + setting.slice(1)}
                          select={(value) =>
                            set(value === 'Light' ? 'light' : value === 'Dark' ? 'dark' : 'system')
                          }
                        />
                        <Picker
                          label={es ? 'Color de acento' : 'Accent color'}
                          items={Object.keys(colors)}
                          value={color}
                          select={setColor}
                        />
                        <Picker
                          icon="globe"
                          label={es ? 'Idioma' : 'App language'}
                          items={languages}
                          value={language}
                          select={setLanguage}
                        />
                        <div className="settings-row">
                          <Icon name="haptics" />
                          <span className="settings-label">
                            {es ? 'Vibración' : 'Haptic feedback'}
                          </span>
                          <Switch.Root
                            style={{ accentColor: accent }}
                            aria-label={es ? 'Vibración' : 'Haptic feedback'}
                            checked={haptics}
                            onCheckedChange={(next) => {
                              setFeedback(next ? 'on' : 'off')
                              if (next) One.Haptics.selection()
                            }}
                          >
                            <Switch.Thumb />
                          </Switch.Root>
                        </div>
                        {feedbackApi ? (
                          <Button className="settings-row" onClick={() => setReporting(true)}>
                            <Icon name="bug" />
                            <span className="settings-label">
                              {es ? 'Reportar error o comentario' : 'Report bug or feedback'}
                            </span>
                            <span aria-hidden="true">›</span>
                          </Button>
                        ) : null}
                      </div>
                      {signedIn && <SignOut es={es} close={() => setSettings(false)} />}
                    </>
                  )}
                </div>
              ) : null}
            </Scroll>
          </SafeArea.View>
        </Sheet.Popup>
      </Sheet.Viewport>
    </Sheet.Root>
  )
  if (customChrome) {
    return (
      <div
        aria-hidden={paused}
        className={'mobile-shell mobile-shell-custom mobile-' + scheme}
        style={{ '--accent': accent, overflow: 'hidden' }}
      >
        <Home
          onOpenSettings={openSettings}
          onOpenLogin={onLogin}
          signedIn={signedIn}
          scheme={scheme}
        />
        {settingsSheet}
      </div>
    )
  }
  return (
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
      <Home onOpenSettings={openSettings} onOpenLogin={onLogin} signedIn={signedIn} scheme={scheme} />
      {settingsSheet}
    </SafeArea.View>
  )
}

export const mobile = {
  Screen: MobileScreen,
  Agreement,
  useScheme: () => useUserScheme().value,
}
