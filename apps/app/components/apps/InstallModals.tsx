import { One } from 'one'
import * as UI from 'one/ui'
import { useMemo, useState, type ReactNode } from 'react'
import { encodeQrVector } from '../../lib/qr'
import type { AppItem, PlatformKey } from '../../lib/types'
import { Glyph, PlatformIcon } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'

const IS_STORE_MOBILE = One.platform === 'ios' || One.platform === 'android'

export function QrVectorView({ value, size = 152 }: { value: string; size?: number }) {
  const qr = useMemo(() => encodeQrVector(value || 'https://www.disposabl.dev'), [value])
  if (!qr) return null
  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 12,
        borderRadius: 18,
        backgroundColor: '#ffffff',
        border: '1px solid rgba(15, 23, 42, 0.1)',
      }}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${qr.size} ${qr.size}`}
        fill="none"
        role="img"
        aria-label={`QR code for ${value}`}
        style={{ display: 'block' }}
      >
        <rect x={0} y={0} width={qr.size} height={qr.size} fill="#ffffff" />
        <path d={qr.path} fill="#0f172a" />
      </svg>
    </div>
  )
}

function ModalShell({
  open,
  onOpenChange,
  ariaLabel,
  title,
  leading,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  ariaLabel: string
  title: string
  leading?: ReactNode
  children: ReactNode
}) {
  if (!open) return null
  return (
    <UI.Dialog.Root open onOpenChange={onOpenChange}>
      <UI.Dialog.Backdrop className="ds-dialog-backdrop" />
      <UI.Dialog.Viewport className="ds-dialog-viewport">
        <UI.Dialog.Popup className="ds-dialog-popup" aria-label={ariaLabel}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              {leading}
              <UI.Dialog.Title
                style={{ margin: 0, fontSize: 18, fontWeight: 700, letterSpacing: '-0.02em' }}
              >
                {title}
              </UI.Dialog.Title>
            </div>
            <UI.Dialog.Close className="ds-btn ds-icon-circle-sm" aria-label="Close">
              <Glyph name="close" size={16} />
            </UI.Dialog.Close>
          </div>
          {children}
        </UI.Dialog.Popup>
      </UI.Dialog.Viewport>
    </UI.Dialog.Root>
  )
}

function InstallOptionRow({
  icon,
  title,
  subtitle,
  action,
}: {
  icon: ReactNode
  title: string
  subtitle?: string
  action?: ReactNode
}) {
  return (
    <div
      style={{
        padding: '12px 14px',
        borderRadius: 16,
        backgroundColor: 'var(--ds-surface-2)',
        border: '1px solid var(--ds-border)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, flex: 1 }}>
        {icon}
        <div style={{ minWidth: 0, flex: 1 }}>
          <div
            style={{
              fontSize: 14,
              fontWeight: 650,
              color: 'var(--ds-ink)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {title}
          </div>
          {subtitle ? (
            <div
              style={{
                fontSize: 12,
                color: 'var(--ds-ink-muted)',
                marginTop: 1,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {subtitle}
            </div>
          ) : null}
        </div>
      </div>
      {action ? <div style={{ flexShrink: 0 }}>{action}</div> : null}
    </div>
  )
}

function QrInstallHero({
  title,
  badge,
  icon,
  description,
  url,
  qrSize,
  downloadLabel,
  copyAriaLabel,
  onCopy,
}: {
  title: string
  badge: string
  icon?: ReactNode
  description: string
  url: string
  qrSize: number
  downloadLabel: string
  copyAriaLabel: string
  onCopy: () => void
}) {
  return (
    <div
      style={{
        padding: 14,
        borderRadius: 18,
        backgroundColor: 'var(--ds-surface-2)',
        border: '1px solid var(--ds-border)',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      <div
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {icon}
          <span style={{ fontSize: 14.5, fontWeight: 650 }}>{title}</span>
        </div>
        <span
          style={{
            fontSize: 11,
            fontWeight: 700,
            padding: '2px 8px',
            borderRadius: 999,
            backgroundColor: 'var(--ds-emerald-soft)',
            color: 'var(--ds-emerald)',
          }}
        >
          {badge}
        </span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
        <QrVectorView value={url} size={qrSize} />
        <div style={{ flex: 1, minWidth: 160, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 13, color: 'var(--ds-ink-secondary)', lineHeight: 1.45 }}>
            {description}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="ds-btn ds-primary-pill"
              onClick={() => void One.Linking.open(url)}
              style={{ minHeight: 36, padding: '0 14px', fontSize: 13 }}
            >
              <Glyph name="download" size={14} />
              <span>{downloadLabel}</span>
            </button>
            <button
              type="button"
              className="ds-btn ds-icon-circle-sm"
              aria-label={copyAriaLabel}
              onClick={onCopy}
            >
              <Glyph name="copy" size={14} />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

export function IosInstallModal({
  open,
  onOpenChange,
  app,
  downloadUrl,
  previewMode = false,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
  downloadUrl?: string
  previewMode?: boolean
}) {
  const { showToast } = useWorkspace()
  const webUrl =
    app.deployments.find((d) => d.platform === 'web' && d.url)?.url ||
    `https://${app.slug}.disposabl.xyz`
  const repoUrl =
    app.githubOwner && app.githubRepoName
      ? `https://github.com/${app.githubOwner}/${app.githubRepoName}`
      : null
  const isOfficialTestFlight = Boolean(
    downloadUrl &&
    /^https:\/\/(testflight\.apple\.com|beta\.itunes\.apple\.com)\//i.test(downloadUrl),
  )

  // App Store Guideline 2.5.2 compliance: NEVER show IPA downloads, AppDrop, or sideloading inside mobile store apps.
  if (IS_STORE_MOBILE) {
    const webHost = webUrl.replace(/^https?:\/\//, '')
    return (
      <ModalShell
        open={open}
        onOpenChange={onOpenChange}
        ariaLabel={`${app.name} iOS release`}
        title="iOS"
        leading={<PlatformIcon platform="ios" size={22} />}
      >
        <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.4, color: 'var(--ds-ink-secondary)' }}>
          Ship via TestFlight or open on Web.
        </p>

        <InstallOptionRow
          icon={<PlatformIcon platform="testflight" size={22} />}
          title="TestFlight"
          subtitle={isOfficialTestFlight ? 'Official beta' : 'disposabl.dev'}
          action={
            isOfficialTestFlight && downloadUrl ? (
              <button
                type="button"
                className="ds-btn ds-icon-circle-sm"
                aria-label="Open TestFlight"
                onClick={() => void One.Linking.open(downloadUrl)}
                style={{
                  backgroundColor: 'var(--ds-inverse)',
                  color: 'var(--ds-inverse-ink)',
                  borderColor: 'transparent',
                }}
              >
                <Glyph name="external" size={14} />
              </button>
            ) : undefined
          }
        />

        <InstallOptionRow
          icon={<PlatformIcon platform="web" size={22} />}
          title="Web"
          subtitle={webHost}
          action={
            <button
              type="button"
              className="ds-btn ds-icon-circle-sm"
              aria-label="Open web app"
              onClick={() => void One.Linking.open(webUrl)}
            >
              <Glyph name="external" size={14} />
            </button>
          }
        />

        {repoUrl ? (
          <InstallOptionRow
            icon={<Glyph name="github" size={20} />}
            title="GitHub"
            subtitle={`${app.githubOwner}/${app.githubRepoName}`}
            action={
              <button
                type="button"
                className="ds-btn ds-icon-circle-sm"
                aria-label="Open GitHub repository"
                onClick={() => void One.Linking.open(repoUrl)}
              >
                <Glyph name="external" size={14} />
              </button>
            }
          />
        ) : null}
      </ModalShell>
    )
  }

  const installLink = downloadUrl || `https://${app.slug}.disposabl.dev/download?platform=ios`

  return (
    <ModalShell
      open={open}
      onOpenChange={onOpenChange}
      ariaLabel={`Install ${app.name} on iPhone`}
      title="iOS"
      leading={<PlatformIcon platform="ios" size={22} />}
    >
      {!previewMode ? (
        <InstallOptionRow
          icon={<PlatformIcon platform="testflight" size={20} />}
          title="TestFlight"
          subtitle="App Store & OTA"
          action={
            isOfficialTestFlight && downloadUrl ? (
              <button
                type="button"
                className="ds-btn ds-primary-pill"
                onClick={() => void One.Linking.open(downloadUrl)}
                style={{ minHeight: 32, padding: '0 12px', fontSize: 12.5 }}
              >
                <span>Open</span>
              </button>
            ) : (
              <button
                type="button"
                className="ds-btn ds-secondary-pill"
                onClick={() => {
                  onOpenChange(false)
                  showToast('Configure App Store Connect secrets in your repo for auto-TestFlight')
                }}
                style={{ minHeight: 32, padding: '0 11px', fontSize: 12 }}
              >
                <span>Setup</span>
              </button>
            )
          }
        />
      ) : null}
      <InstallOptionRow
        icon={<PlatformIcon platform="macos" size={20} />}
        title="Disposabl for Mac"
        subtitle="Sign & install over WiFi or USB"
        action={
          <button
            type="button"
            className="ds-btn ds-secondary-pill"
            onClick={() => void One.Linking.open('https://www.disposabl.dev/downloads')}
            style={{ minHeight: 32, padding: '0 11px', fontSize: 12 }}
          >
            <span>Get Mac</span>
          </button>
        }
      />
      <QrInstallHero
        title="Direct IPA"
        badge="Desktop"
        icon={<Glyph name="bolt" size={16} color="var(--ds-emerald)" />}
        description="Sign with Disposabl Mac or Xcode."
        url={installLink}
        qrSize={112}
        downloadLabel="Download IPA"
        copyAriaLabel="Copy iOS build link"
        onCopy={() => {
          void One.Clipboard.setString(installLink)
          One.Haptics.selection()
          showToast('Build link copied', 'success')
        }}
      />
    </ModalShell>
  )
}

export function AndroidInstallModal({
  open,
  onOpenChange,
  app,
  downloadUrl,
  previewMode = false,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
  downloadUrl?: string
  previewMode?: boolean
}) {
  const { showToast } = useWorkspace()
  const webUrl =
    app.deployments.find((d) => d.platform === 'web' && d.url)?.url ||
    `https://${app.slug}.disposabl.xyz`
  const repoUrl =
    app.githubOwner && app.githubRepoName
      ? `https://github.com/${app.githubOwner}/${app.githubRepoName}`
      : null
  const isOfficialPlay = Boolean(downloadUrl && /^https:\/\/play\.google\.com\//i.test(downloadUrl))

  // Google Play Policy compliance: NEVER offer direct APK downloads or sideloading inside mobile store apps.
  if (IS_STORE_MOBILE) {
    const webHost = webUrl.replace(/^https?:\/\//, '')
    return (
      <ModalShell
        open={open}
        onOpenChange={onOpenChange}
        ariaLabel={`${app.name} Android release`}
        title="Android"
        leading={<PlatformIcon platform="android" size={22} />}
      >
        <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.4, color: 'var(--ds-ink-secondary)' }}>
          Ship via Google Play or open on Web.
        </p>

        <InstallOptionRow
          icon={<PlatformIcon platform="google-play" size={22} />}
          title="Google Play"
          subtitle={isOfficialPlay ? 'Testing track' : 'disposabl.dev'}
          action={
            isOfficialPlay && downloadUrl ? (
              <button
                type="button"
                className="ds-btn ds-icon-circle-sm"
                aria-label="Open Google Play"
                onClick={() => void One.Linking.open(downloadUrl)}
                style={{
                  backgroundColor: 'var(--ds-inverse)',
                  color: 'var(--ds-inverse-ink)',
                  borderColor: 'transparent',
                }}
              >
                <Glyph name="external" size={14} />
              </button>
            ) : undefined
          }
        />

        <InstallOptionRow
          icon={<PlatformIcon platform="web" size={22} />}
          title="Web"
          subtitle={webHost}
          action={
            <button
              type="button"
              className="ds-btn ds-icon-circle-sm"
              aria-label="Open web app"
              onClick={() => void One.Linking.open(webUrl)}
            >
              <Glyph name="external" size={14} />
            </button>
          }
        />

        {repoUrl ? (
          <InstallOptionRow
            icon={<Glyph name="github" size={20} />}
            title="GitHub"
            subtitle={`${app.githubOwner}/${app.githubRepoName}`}
            action={
              <button
                type="button"
                className="ds-btn ds-icon-circle-sm"
                aria-label="Open GitHub repository"
                onClick={() => void One.Linking.open(repoUrl)}
              >
                <Glyph name="external" size={14} />
              </button>
            }
          />
        ) : null}
      </ModalShell>
    )
  }

  const apkLink = downloadUrl || `https://${app.slug}.disposabl.dev/download?platform=android`

  return (
    <ModalShell
      open={open}
      onOpenChange={onOpenChange}
      ariaLabel={`Install ${app.name} on Android`}
      title="Android"
      leading={<PlatformIcon platform="android" size={22} />}
    >
      {!previewMode ? (
        <InstallOptionRow
          icon={<PlatformIcon platform="google-play" size={22} />}
          title="Google Play"
          subtitle="Signed AAB on merge"
          action={
            isOfficialPlay && downloadUrl ? (
              <button
                type="button"
                className="ds-btn ds-icon-circle-sm"
                aria-label="Open Google Play"
                onClick={() => void One.Linking.open(downloadUrl)}
                style={{
                  backgroundColor: 'var(--ds-inverse)',
                  color: 'var(--ds-inverse-ink)',
                  borderColor: 'transparent',
                }}
              >
                <Glyph name="external" size={14} />
              </button>
            ) : (
              <button
                type="button"
                className="ds-btn ds-secondary-pill"
                onClick={() => {
                  onOpenChange(false)
                  showToast('Add GOOGLE_PLAY_SERVICE_ACCOUNT in repo secrets for Play Testing')
                }}
                style={{ minHeight: 34, padding: '0 12px', fontSize: 12.5 }}
              >
                <span>Setup</span>
              </button>
            )
          }
        />
      ) : null}
      <InstallOptionRow
        icon={<PlatformIcon platform="macos" size={20} />}
        title="Disposabl for Mac"
        subtitle="1-click WiFi & USB ADB install"
        action={
          <button
            type="button"
            className="ds-btn ds-secondary-pill"
            onClick={() => void One.Linking.open('https://www.disposabl.dev/downloads')}
            style={{ minHeight: 32, padding: '0 11px', fontSize: 12 }}
          >
            <span>Get Mac</span>
          </button>
        }
      />
      <QrInstallHero
        title="Direct APK"
        badge="Desktop"
        description="Download or scan on Android."
        url={apkLink}
        qrSize={128}
        downloadLabel="Download APK"
        copyAriaLabel="Copy Android build link"
        onCopy={() => {
          void One.Clipboard.setString(apkLink)
          showToast('Android build link copied', 'success')
        }}
      />
    </ModalShell>
  )
}

export function QrShareModal({
  open,
  onOpenChange,
  app,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
}) {
  const { showToast } = useWorkspace()
  const [target, setTarget] = useState<'web' | 'ios' | 'android'>('web')

  const effectiveTarget = IS_STORE_MOBILE ? 'web' : target
  const targetUrl = useMemo(() => {
    const dep = app.deployments.find((d) => d.platform === effectiveTarget && d.url)
    if (dep?.url) return dep.url
    return effectiveTarget === 'web'
      ? `https://${app.slug}.disposabl.xyz`
      : `https://${app.slug}.disposabl.dev/download?platform=${effectiveTarget}`
  }, [app.deployments, app.slug, effectiveTarget])

  return (
    <ModalShell
      open={open}
      onOpenChange={onOpenChange}
      ariaLabel={`Share ${app.name}`}
      title={`Share ${app.name}`}
    >
      {!IS_STORE_MOBILE ? (
        <div
          role="tablist"
          aria-label="Choose link platform"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
            gap: 6,
            padding: 4,
            borderRadius: 999,
            backgroundColor: 'var(--ds-surface-2)',
          }}
        >
          {(['web', 'ios', 'android'] as const).map((p) => {
            const selected = target === p
            return (
              <button
                key={p}
                type="button"
                role="tab"
                aria-selected={selected}
                className="ds-btn"
                onClick={() => {
                  One.Haptics.selection()
                  setTarget(p)
                }}
                style={{
                  minHeight: 36,
                  borderRadius: 999,
                  backgroundColor: selected ? 'var(--ds-surface)' : 'transparent',
                  boxShadow: selected ? '0 2px 8px rgba(0,0,0,0.08)' : 'none',
                  fontSize: 13,
                  fontWeight: 600,
                  gap: 7,
                }}
              >
                <PlatformIcon platform={p} size={15} />
                <span>{p === 'web' ? 'Web' : p === 'ios' ? 'iPhone' : 'Android'}</span>
              </button>
            )
          })}
        </div>
      ) : null}

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 14,
          paddingBlock: 6,
        }}
      >
        <QrVectorView value={targetUrl} size={168} />
        <div
          style={{
            fontSize: 12.5,
            color: 'var(--ds-ink-muted)',
            maxWidth: '100%',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {targetUrl}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className="ds-btn ds-primary-pill"
            onClick={() => {
              void One.Clipboard.setString(targetUrl)
              One.Haptics.selection()
              showToast('Link copied', 'success')
            }}
          >
            <Glyph name="copy" size={14} />
            <span>Copy</span>
          </button>
          <button
            type="button"
            className="ds-btn ds-secondary-pill"
            onClick={() => void One.Linking.open(targetUrl)}
          >
            <Glyph name="external" size={14} />
            <span>Open</span>
          </button>
        </div>
      </div>
    </ModalShell>
  )
}

const CONSUMER_OPTIONS: ReadonlyArray<{ key: PlatformKey; label: string; locked?: boolean }> = [
  { key: 'web', label: 'Web', locked: true },
  { key: 'ios', label: 'iOS' },
  { key: 'android', label: 'Android' },
  { key: 'macos', label: 'macOS' },
]

const DEV_OPTIONS: ReadonlyArray<{ key: PlatformKey; label: string }> = [
  { key: 'api', label: 'API' },
  { key: 'mcp', label: 'MCP' },
  { key: 'cli', label: 'CLI' },
  { key: 'sdk', label: 'SDK' },
  { key: 'claude-plugin', label: 'Claude' },
  { key: 'codex-plugin', label: 'Codex' },
]

function extractErrorUrl(err: unknown): string | null {
  const raw =
    typeof err === 'object' && err !== null && 'data' in err
      ? String((err as { data: unknown }).data)
      : err instanceof Error
        ? err.message
        : String(err)
  return raw.match(/https?:\/\/[^\s"'<>]+/)?.[0] ?? null
}

export function NewAppModal() {
  const {
    newAppOpen,
    setNewAppOpen,
    createApp,
    selectApp,
    connections,
    connectProvider,
    isAuthenticated,
    showToast,
  } = useWorkspace()

  const [name, setName] = useState('')
  const [platforms, setPlatforms] = useState<PlatformKey[]>(['web', 'ios', 'android'])
  const [authEnabled, setAuthEnabled] = useState(true)
  const [showDevSurfaces, setShowDevSurfaces] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [errorActionUrl, setErrorActionUrl] = useState<string | null>(null)

  const slugPreview = useMemo(
    () =>
      name
        .toLowerCase()
        .match(/[a-z0-9]+/g)
        ?.join('-') || 'my-app',
    [name],
  )

  const togglePlatform = (key: PlatformKey) => {
    if (key === 'web') return
    One.Haptics.selection()
    setPlatforms((prev) => (prev.includes(key) ? prev.filter((p) => p !== key) : [...prev, key]))
  }

  const handleCreate = async () => {
    const trimmed = name.trim()
    if (!trimmed || submitting) return
    setSubmitting(true)
    setErrorMsg(null)
    setErrorActionUrl(null)
    try {
      await createApp({ name: trimmed, platforms, features: authEnabled ? ['authentication'] : [] })
      One.Haptics.notification('success')
      setNewAppOpen(false)
      setName('')
      selectApp(slugPreview, true)
      showToast(`Created ${trimmed}`, 'success')
    } catch (err) {
      const url = extractErrorUrl(err)
      setErrorActionUrl(url)
      setErrorMsg(
        url
          ? 'Connect account to continue.'
          : err instanceof Error
            ? err.message
            : 'Could not create app',
      )
    } finally {
      setSubmitting(false)
    }
  }

  const missingConnections = isAuthenticated && (!connections.github || !connections.convex)

  return (
    <ModalShell
      open={newAppOpen}
      onOpenChange={setNewAppOpen}
      ariaLabel="Create new app"
      title="New App"
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <UI.Input
          aria-label="App name"
          placeholder="Secret Santa"
          value={name}
          onValueChange={setName}
          style={{
            width: '100%',
            minHeight: 46,
            padding: '0 14px',
            borderRadius: 14,
            backgroundColor: 'var(--ds-surface-2)',
            border: '1px solid var(--ds-border-strong)',
            color: 'var(--ds-ink)',
            fontSize: 15.5,
            fontFamily: 'var(--app-font)',
            boxSizing: 'border-box',
          }}
        />
        <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)', paddingLeft: 4 }}>
          {slugPreview}.disposabl.dev
        </span>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8 }}>
        {CONSUMER_OPTIONS.map((opt) => {
          const active = platforms.includes(opt.key)
          return (
            <button
              key={opt.key}
              type="button"
              className="ds-btn"
              aria-pressed={active}
              aria-label={`${opt.label}${opt.locked ? ' (always on)' : ''}`}
              onClick={() => togglePlatform(opt.key)}
              style={{
                flexDirection: 'column',
                gap: 7,
                minHeight: 74,
                borderRadius: 16,
                border: active ? '1.5px solid var(--ds-ink)' : '1px solid var(--ds-border)',
                backgroundColor: active ? 'var(--ds-surface-2)' : 'transparent',
                opacity: active ? 1 : 0.52,
              }}
            >
              <PlatformIcon platform={opt.key} size={22} />
              <span style={{ fontSize: 12, fontWeight: 600 }}>{opt.label}</span>
            </button>
          )
        })}
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <button
          type="button"
          className="ds-btn"
          aria-pressed={authEnabled}
          onClick={() => {
            One.Haptics.selection()
            setAuthEnabled((v) => !v)
          }}
          style={{
            minHeight: 36,
            padding: '0 12px',
            borderRadius: 999,
            border: '1px solid var(--ds-border)',
            backgroundColor: authEnabled ? 'var(--ds-emerald-soft)' : 'transparent',
            color: authEnabled ? 'var(--ds-emerald)' : 'var(--ds-ink-secondary)',
            fontSize: 12.5,
            fontWeight: 600,
            gap: 6,
          }}
        >
          <Glyph name="lock" size={14} />
          <span>Auth</span>
        </button>

        <button
          type="button"
          className="ds-btn"
          aria-expanded={showDevSurfaces}
          onClick={() => setShowDevSurfaces((v) => !v)}
          style={{
            minHeight: 36,
            padding: '0 10px',
            color: 'var(--ds-ink-secondary)',
            fontSize: 12.5,
            fontWeight: 600,
            gap: 5,
          }}
        >
          <Glyph name="code" size={14} />
          <span>Dev</span>
          <Glyph name={showDevSurfaces ? 'chevron-down' : 'chevron-right'} size={14} />
        </button>
      </div>

      {showDevSurfaces ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {DEV_OPTIONS.map((opt) => {
            const active = platforms.includes(opt.key)
            return (
              <button
                key={opt.key}
                type="button"
                className="ds-btn"
                aria-pressed={active}
                onClick={() => togglePlatform(opt.key)}
                style={{
                  minHeight: 36,
                  padding: '0 12px',
                  borderRadius: 999,
                  border: active ? '1.5px solid var(--ds-ink)' : '1px solid var(--ds-border)',
                  backgroundColor: active ? 'var(--ds-surface-2)' : 'transparent',
                  fontSize: 12.5,
                  fontWeight: 600,
                  gap: 6,
                }}
              >
                <PlatformIcon platform={opt.key} size={15} />
                <span>{opt.label}</span>
              </button>
            )
          })}
        </div>
      ) : null}

      {missingConnections ? (
        <div
          style={{
            padding: '10px 12px',
            borderRadius: 14,
            backgroundColor: 'var(--ds-surface-2)',
            border: '1px solid var(--ds-border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <span style={{ fontSize: 12.5, color: 'var(--ds-ink-secondary)', fontWeight: 550 }}>
            Connect
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            {!connections.github ? (
              <button
                type="button"
                className="ds-btn ds-secondary-pill"
                onClick={() =>
                  void connectProvider('github').then((f) => f?.url && void One.Linking.open(f.url))
                }
                style={{ minHeight: 32, padding: '0 10px', fontSize: 12 }}
              >
                <Glyph name="github" size={14} />
                <span>GitHub</span>
              </button>
            ) : null}
            {!connections.convex ? (
              <button
                type="button"
                className="ds-btn ds-secondary-pill"
                onClick={() =>
                  void connectProvider('convex').then((f) => f?.url && void One.Linking.open(f.url))
                }
                style={{ minHeight: 32, padding: '0 10px', fontSize: 12 }}
              >
                <Glyph name="convex" size={14} />
                <span>Convex</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {errorMsg ? (
        <div
          role="alert"
          style={{
            padding: '10px 12px',
            borderRadius: 14,
            backgroundColor: 'var(--ds-error-soft)',
            color: 'var(--ds-error)',
            fontSize: 13,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <span>{errorMsg}</span>
          {errorActionUrl ? (
            <button
              type="button"
              className="ds-btn ds-primary-pill"
              onClick={() => void One.Linking.open(errorActionUrl)}
              style={{ minHeight: 32, padding: '0 12px', fontSize: 12 }}
            >
              <span>Connect</span>
            </button>
          ) : null}
        </div>
      ) : null}

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
        <UI.Dialog.Close className="ds-btn ds-secondary-pill">Cancel</UI.Dialog.Close>
        <button
          type="button"
          className="ds-btn ds-primary-pill"
          disabled={!name.trim() || submitting}
          onClick={() => void handleCreate()}
        >
          <span>{submitting ? 'Creating…' : 'Create'}</span>
        </button>
      </div>
    </ModalShell>
  )
}
