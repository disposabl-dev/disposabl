import { platform } from 'one'
import { Dialog } from 'one/ui'
import { useMemo, useState, type ReactNode } from 'react'
import { copyText, hapticSelection, openExternalUrl } from '../../lib/native'
import { encodeQrVector } from '../../lib/qr'
import type { AppItem } from '../../lib/types'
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
