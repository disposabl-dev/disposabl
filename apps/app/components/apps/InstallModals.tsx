import { platform } from 'one'
import { Dialog, Input } from 'one/ui'
import { useMemo, useState, type ReactNode } from 'react'
import { copyText, hapticNotification, hapticSelection, openExternalUrl } from '../../lib/native'
import { encodeQrVector } from '../../lib/qr'
import type { AppItem, PlatformKey } from '../../lib/types'
import { Glyph, PlatformIcon } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'

const IS_STORE_MOBILE = platform === 'ios' || platform === 'android'

export function QrVectorView({ value, size = 152 }: { value: string; size?: number }) {
  const qr = useMemo(() => encodeQrVector(value || 'https://www.disposabl.dev'), [value])
  if (!qr) return null
  return (
    <div className="ds-modal-qr">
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
    <Dialog.Root open onOpenChange={onOpenChange}>
      <Dialog.Viewport className="ds-dialog-viewport">
        <Dialog.Backdrop className="ds-dialog-backdrop" />
        <Dialog.Popup className="ds-dialog-popup" aria-label={ariaLabel}>
          <div className="ds-row-between">
            <div className="ds-row" style={{ gap: 10 }}>
              {leading}
              <Dialog.Title className="ds-modal-title">{title}</Dialog.Title>
            </div>
            <Dialog.Close className="ds-btn ds-icon-circle-sm" aria-label="Close">
              <Glyph name="close" size={16} />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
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
    <div className="ds-modal-card">
      <div className="ds-row" style={{ gap: 12, minWidth: 0, flex: 1 }}>
        {icon}
        <div style={{ minWidth: 0, flex: 1 }}>
          <div
            className="ds-truncate"
            style={{ fontSize: 14, fontWeight: 650, color: 'var(--ds-ink)' }}
          >
            {title}
          </div>
          {subtitle ? (
            <div
              className="ds-truncate"
              style={{ fontSize: 12, color: 'var(--ds-ink-muted)', marginTop: 1 }}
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
    <div className="ds-modal-hero">
      <div className="ds-row-between">
        <div className="ds-row">
          {icon}
          <span style={{ fontSize: 14.5, fontWeight: 650 }}>{title}</span>
        </div>
        <span className="ds-modal-badge">{badge}</span>
      </div>
      <div className="ds-row" style={{ gap: 16, flexWrap: 'wrap' }}>
        <QrVectorView value={url} size={qrSize} />
        <div className="ds-col" style={{ flex: 1, minWidth: 160 }}>
          <div style={{ fontSize: 13, color: 'var(--ds-ink-secondary)', lineHeight: 1.45 }}>
            {description}
          </div>
          <div className="ds-row" style={{ flexWrap: 'wrap' }}>
            <button
              type="button"
              className="ds-btn ds-primary-pill ds-pill-md"
              onClick={() => void openExternalUrl(url)}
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

const MOBILE_INSTALL_CFG = {
  ios: {
    title: 'iOS',
    storeIcon: 'testflight' as const,
    storeName: 'TestFlight',
    storeAria: 'Open TestFlight',
    storeLead: 'Ship via TestFlight or open on Web.',
    storeSub: 'Official beta',
    desktopSub: 'App Store & OTA',
    macSub: 'Sign & install over WiFi or USB',
    setupToast: 'Configure App Store Connect secrets in your repo for auto-TestFlight',
    officialRe: /^https:\/\/(testflight\.apple\.com|beta\.itunes\.apple\.com)\//i,
    heroTitle: 'Direct IPA',
    heroDesc: 'Sign with Disposabl Mac or Xcode.',
    heroQr: 112,
    downloadLabel: 'Download IPA',
    copyAria: 'Copy iOS build link',
    copyToast: 'Build link copied',
    targetLabel: 'iPhone',
    bolt: true,
  },
  android: {
    title: 'Android',
    storeIcon: 'google-play' as const,
    storeName: 'Google Play',
    storeAria: 'Open Google Play',
    storeLead: 'Ship via Google Play or open on Web.',
    storeSub: 'Testing track',
    desktopSub: 'Signed AAB on merge',
    macSub: '1-click WiFi & USB ADB install',
    setupToast: 'Add GOOGLE_PLAY_SERVICE_ACCOUNT in repo secrets for Play Testing',
    officialRe: /^https:\/\/play\.google\.com\//i,
    heroTitle: 'Direct APK',
    heroDesc: 'Download or scan on Android.',
    heroQr: 128,
    downloadLabel: 'Download APK',
    copyAria: 'Copy Android build link',
    copyToast: 'Android build link copied',
    targetLabel: 'Android',
    bolt: false,
  },
} as const

function MobileInstallModal({
  kind,
  open,
  onOpenChange,
  app,
  downloadUrl,
  previewMode = false,
}: {
  kind: 'ios' | 'android'
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
  downloadUrl?: string
  previewMode?: boolean
}) {
  const { showToast } = useWorkspace()
  const cfg = MOBILE_INSTALL_CFG[kind]
  const webUrl =
    app.deployments.find((d) => d.platform === 'web' && d.url)?.url ||
    `https://${app.slug}.disposabl.xyz`
  const repoUrl =
    app.githubOwner && app.githubRepoName
      ? `https://github.com/${app.githubOwner}/${app.githubRepoName}`
      : null
  const isOfficial = Boolean(downloadUrl && cfg.officialRe.test(downloadUrl))

  if (IS_STORE_MOBILE) {
    return (
      <ModalShell
        open={open}
        onOpenChange={onOpenChange}
        ariaLabel={`${app.name} ${cfg.title} release`}
        title={cfg.title}
        leading={<PlatformIcon platform={kind} size={22} />}
      >
        <p className="ds-modal-lead">{cfg.storeLead}</p>
        <InstallOptionRow
          icon={<PlatformIcon platform={cfg.storeIcon} size={22} />}
          title={cfg.storeName}
          subtitle={isOfficial ? cfg.storeSub : 'disposabl.dev'}
          action={
            isOfficial && downloadUrl ? (
              <button
                type="button"
                className="ds-btn ds-icon-circle-sm ds-modal-inv-icon"
                aria-label={cfg.storeAria}
                onClick={() => void openExternalUrl(downloadUrl)}
              >
                <Glyph name="external" size={14} />
              </button>
            ) : undefined
          }
        />
        <InstallOptionRow
          icon={<PlatformIcon platform="web" size={22} />}
          title="Web"
          subtitle={webUrl.replace(/^https?:\/\//, '')}
          action={
            <button
              type="button"
              className="ds-btn ds-icon-circle-sm"
              aria-label="Open web app"
              onClick={() => void openExternalUrl(webUrl)}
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
                onClick={() => void openExternalUrl(repoUrl)}
              >
                <Glyph name="external" size={14} />
              </button>
            }
          />
        ) : null}
      </ModalShell>
    )
  }

  const installLink = downloadUrl || `https://${app.slug}.disposabl.dev/download?platform=${kind}`
  return (
    <ModalShell
      open={open}
      onOpenChange={onOpenChange}
      ariaLabel={`Install ${app.name} on ${cfg.targetLabel}`}
      title={cfg.title}
      leading={<PlatformIcon platform={kind} size={22} />}
    >
      {!previewMode ? (
        <InstallOptionRow
          icon={<PlatformIcon platform={cfg.storeIcon} size={21} />}
          title={cfg.storeName}
          subtitle={cfg.desktopSub}
          action={
            isOfficial && downloadUrl ? (
              <button
                type="button"
                className="ds-btn ds-primary-pill ds-pill-sm"
                onClick={() => void openExternalUrl(downloadUrl)}
              >
                <span>Open</span>
              </button>
            ) : (
              <button
                type="button"
                className="ds-btn ds-secondary-pill ds-pill-sm"
                onClick={() => {
                  onOpenChange(false)
                  showToast(cfg.setupToast)
                }}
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
        subtitle={cfg.macSub}
        action={
          <button
            type="button"
            className="ds-btn ds-secondary-pill ds-pill-sm"
            onClick={() => void openExternalUrl('https://www.disposabl.dev/downloads')}
          >
            <span>Get Mac</span>
          </button>
        }
      />
      <QrInstallHero
        title={cfg.heroTitle}
        badge="Desktop"
        icon={cfg.bolt ? <Glyph name="bolt" size={16} color="var(--ds-emerald)" /> : undefined}
        description={cfg.heroDesc}
        url={installLink}
        qrSize={cfg.heroQr}
        downloadLabel={cfg.downloadLabel}
        copyAriaLabel={cfg.copyAria}
        onCopy={() => {
          void copyText(installLink)
          hapticSelection()
          showToast(cfg.copyToast, 'success')
        }}
      />
    </ModalShell>
  )
}

export const IosInstallModal = (props: Omit<Parameters<typeof MobileInstallModal>[0], 'kind'>) => (
  <MobileInstallModal {...props} kind="ios" />
)
export const AndroidInstallModal = (
  props: Omit<Parameters<typeof MobileInstallModal>[0], 'kind'>,
) => <MobileInstallModal {...props} kind="android" />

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
    return (
      dep?.url ||
      (effectiveTarget === 'web'
        ? `https://${app.slug}.disposabl.xyz`
        : `https://${app.slug}.disposabl.dev/download?platform=${effectiveTarget}`)
    )
  }, [app.deployments, app.slug, effectiveTarget])

  return (
    <ModalShell
      open={open}
      onOpenChange={onOpenChange}
      ariaLabel={`Share ${app.name}`}
      title={`Share ${app.name}`}
    >
      {!IS_STORE_MOBILE ? (
        <div role="tablist" aria-label="Choose link platform" className="ds-modal-seg">
          {(['web', 'ios', 'android'] as const).map((p) => (
            <button
              key={p}
              type="button"
              role="tab"
              aria-selected={target === p}
              className="ds-btn ds-modal-seg-tab"
              onClick={() => {
                hapticSelection()
                setTarget(p)
              }}
            >
              <PlatformIcon platform={p} size={15} />
              <span>{p === 'web' ? 'Web' : p === 'ios' ? 'iPhone' : 'Android'}</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className="ds-col" style={{ alignItems: 'center', gap: 14, paddingBlock: 6 }}>
        <QrVectorView value={targetUrl} size={168} />
        <div
          className="ds-truncate"
          style={{ fontSize: 12.5, color: 'var(--ds-ink-muted)', maxWidth: '100%' }}
        >
          {targetUrl}
        </div>
        <div className="ds-row">
          <button
            type="button"
            className="ds-btn ds-primary-pill"
            onClick={() => {
              void copyText(targetUrl)
              hapticSelection()
              showToast('Link copied', 'success')
            }}
          >
            <Glyph name="copy" size={14} />
            <span>Copy</span>
          </button>
          <button
            type="button"
            className="ds-btn ds-secondary-pill"
            onClick={() => void openExternalUrl(targetUrl)}
          >
            <Glyph name="external" size={14} />
            <span>Open</span>
          </button>
        </div>
      </div>
    </ModalShell>
  )
}

const CONSUMER_OPTIONS: ReadonlyArray<{ key: PlatformKey; label: string }> = [
  { key: 'web', label: 'Web' },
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
    hapticSelection()
    setPlatforms((prev) =>
      prev.includes(key)
        ? prev.length > 1
          ? prev.filter((p) => p !== key)
          : prev
        : [...prev, key],
    )
  }

  const handleCreate = async () => {
    const trimmed = name.trim()
    if (!trimmed || submitting) return
    setSubmitting(true)
    setErrorMsg(null)
    setErrorActionUrl(null)
    try {
      await createApp({ name: trimmed, platforms, features: authEnabled ? ['authentication'] : [] })
      hapticNotification('success')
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

  return (
    <ModalShell
      open={newAppOpen}
      onOpenChange={setNewAppOpen}
      ariaLabel="Create new app"
      title="New App"
    >
      <div className="ds-col" style={{ gap: 6 }}>
        <Input
          aria-label="App name"
          placeholder="Secret Santa"
          value={name}
          onValueChange={setName}
          className="ds-modal-input"
        />
        <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)', paddingLeft: 4 }}>
          {slugPreview}.disposabl.dev
        </span>
      </div>

      <div className="ds-modal-plat-grid">
        {CONSUMER_OPTIONS.map((opt) => (
          <button
            key={opt.key}
            type="button"
            className="ds-btn ds-modal-plat-tile"
            aria-pressed={platforms.includes(opt.key)}
            aria-label={opt.label}
            onClick={() => togglePlatform(opt.key)}
          >
            <PlatformIcon platform={opt.key} size={22} />
            <span style={{ fontSize: 12, fontWeight: 600 }}>{opt.label}</span>
          </button>
        ))}
      </div>

      <div className="ds-row-between" style={{ flexWrap: 'wrap' }}>
        <button
          type="button"
          className="ds-btn ds-modal-pill-toggle is-auth"
          aria-pressed={authEnabled}
          onClick={() => {
            hapticSelection()
            setAuthEnabled((v) => !v)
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
        <div className="ds-row" style={{ flexWrap: 'wrap' }}>
          {DEV_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              className="ds-btn ds-modal-pill-toggle"
              aria-pressed={platforms.includes(opt.key)}
              onClick={() => togglePlatform(opt.key)}
            >
              <PlatformIcon platform={opt.key} size={15} />
              <span>{opt.label}</span>
            </button>
          ))}
        </div>
      ) : null}

      {isAuthenticated && (!connections.github || !connections.convex) ? (
        <div
          className="ds-modal-card"
          style={{ padding: '10px 12px', borderRadius: 14, flexWrap: 'wrap' }}
        >
          <span style={{ fontSize: 12.5, color: 'var(--ds-ink-secondary)', fontWeight: 550 }}>
            Connect
          </span>
          <div className="ds-row" style={{ gap: 6 }}>
            {!connections.github ? (
              <button
                type="button"
                className="ds-btn ds-secondary-pill ds-pill-sm"
                onClick={() =>
                  void connectProvider('github').then((f) => f?.url && void openExternalUrl(f.url))
                }
              >
                <Glyph name="github" size={14} />
                <span>GitHub</span>
              </button>
            ) : null}
            {!connections.convex ? (
              <button
                type="button"
                className="ds-btn ds-secondary-pill ds-pill-sm"
                onClick={() =>
                  void connectProvider('convex').then((f) => f?.url && void openExternalUrl(f.url))
                }
              >
                <Glyph name="convex" size={14} />
                <span>Convex</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {errorMsg ? (
        <div role="alert" className="ds-modal-alert">
          <span>{errorMsg}</span>
          {errorActionUrl ? (
            <button
              type="button"
              className="ds-btn ds-primary-pill ds-pill-sm"
              onClick={() => void openExternalUrl(errorActionUrl)}
            >
              <span>Connect</span>
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="ds-row" style={{ justifyContent: 'flex-end', paddingTop: 4 }}>
        <Dialog.Close className="ds-btn ds-secondary-pill">Cancel</Dialog.Close>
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
