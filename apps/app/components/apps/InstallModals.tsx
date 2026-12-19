import { platform } from 'one'
import { Dialog } from 'one/ui'
import { useMemo, useState, type ReactNode } from 'react'
import {
  browserInstallUrl,
  resolveBinaryArtifactUrl,
  resolveStoreUrl,
} from '../../lib/appDistribution'
import { copyText, hapticSelection, openExternalUrl } from '../../lib/native'
import { encodeQrVector } from '../../lib/qr'
import type { AppItem } from '../../lib/types'
import { Glyph, PlatformIcon } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'

const IS_STORE_MOBILE = platform === 'ios' || platform === 'android'
const IS_MACOS = platform === 'macos'
const DISPOSABL_MAC_DOWNLOAD_URL = 'https://www.disposabl.dev/downloads'
const APPDROP_URL = 'https://appdrop.app'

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

function StepCircle({ step }: { step: string }) {
  return (
    <span
      className="ds-tabular"
      style={{
        width: 20,
        height: 20,
        borderRadius: 999,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: 11,
        fontWeight: 700,
        backgroundColor: 'var(--ds-surface)',
        border: '1px solid var(--ds-border-strong)',
        color: 'var(--ds-ink-secondary)',
      }}
    >
      {step}
    </span>
  )
}

function InstallOptionRow({
  step,
  icon,
  title,
  badge,
  badgeTone = 'muted',
  subtitle,
  action,
}: {
  step?: string
  icon: ReactNode
  title: string
  badge?: string
  badgeTone?: 'recommended' | 'muted'
  subtitle?: string
  action?: ReactNode
}) {
  return (
    <div className="ds-modal-card">
      <div className="ds-row" style={{ gap: 11, minWidth: 0, flex: 1 }}>
        <div className="ds-row" style={{ gap: 8, flexShrink: 0 }}>
          {step ? <StepCircle step={step} /> : null}
          {icon}
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="ds-row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <span
              className="ds-truncate"
              style={{ fontSize: 14, fontWeight: 650, color: 'var(--ds-ink)' }}
            >
              {title}
            </span>
            {badge ? (
              <span className={`ds-modal-badge${badgeTone === 'muted' ? ' is-muted' : ''}`}>
                {badge}
              </span>
            ) : null}
          </div>
          {subtitle ? (
            <div
              style={{
                fontSize: 12,
                lineHeight: 1.35,
                color: 'var(--ds-ink-muted)',
                marginTop: 2,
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
  step,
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
  step?: string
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
      <div className="ds-row-between" style={{ gap: 8 }}>
        <div className="ds-row" style={{ gap: 8 }}>
          {step ? <StepCircle step={step} /> : null}
          {icon}
          <span style={{ fontSize: 14, fontWeight: 650, color: 'var(--ds-ink)' }}>{title}</span>
        </div>
        <span className="ds-modal-badge is-muted">{badge}</span>
      </div>
      <div className="ds-row" style={{ gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
        <QrVectorView value={url} size={qrSize} />
        <div className="ds-col" style={{ flex: 1, minWidth: 160, gap: 10 }}>
          <div style={{ fontSize: 12.5, color: 'var(--ds-ink-secondary)', lineHeight: 1.45 }}>
            {description}
          </div>
          <div className="ds-row" style={{ flexWrap: 'wrap', gap: 6 }}>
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

function MobileInstallModal({
  kind,
  open,
  onOpenChange,
  app,
  downloadUrl,
  previewMode = false,
  onOpenNearby,
  onOpenPublish,
}: {
  kind: 'ios' | 'android'
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
  downloadUrl?: string
  previewMode?: boolean
  onOpenNearby?: () => void
  onOpenPublish?: (store: 'apple' | 'play') => void
}) {
  const { showToast } = useWorkspace()
  const isIos = kind === 'ios'
  const storeUrl = resolveStoreUrl(app, kind, downloadUrl)
  const binaryUrl = resolveBinaryArtifactUrl(app, kind, downloadUrl)
  const handoffUrl = browserInstallUrl(app.slug, kind)

  // Native iOS / Android apps simply open the web distribution sheet in the system browser.
  if (IS_STORE_MOBILE) {
    return (
      <ModalShell
        open={open}
        onOpenChange={onOpenChange}
        ariaLabel={`Install ${app.name} on ${isIos ? 'iOS' : 'Android'}`}
        title={isIos ? 'Install on iPhone' : 'Install on Android'}
        leading={<PlatformIcon platform={kind} size={22} />}
      >
        <p className="ds-modal-lead">
          Open in your browser to see all install and distribution options.
        </p>
        <div className="ds-row" style={{ justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="ds-btn ds-primary-pill"
            onClick={() => {
              onOpenChange(false)
              void openExternalUrl(handoffUrl)
            }}
          >
            <Glyph name="external" size={14} />
            <span>Open in Browser</span>
          </button>
        </div>
      </ModalShell>
    )
  }

  const handleStoreSetup = () => {
    onOpenChange(false)
    if (onOpenPublish) {
      onOpenPublish(isIos ? 'apple' : 'play')
      return
    }
    showToast(
      isIos
        ? 'Open Publish to connect Apple Developer ($99/yr) for TestFlight'
        : 'Open Publish to connect Google Play ($25 one-time)',
    )
  }

  const handleMacOption = () => {
    if (IS_MACOS && onOpenNearby) {
      onOpenChange(false)
      onOpenNearby()
      return
    }
    void openExternalUrl(DISPOSABL_MAC_DOWNLOAD_URL)
  }

  if (isIos) {
    return (
      <ModalShell
        open={open}
        onOpenChange={onOpenChange}
        ariaLabel={`Download and install ${app.name} on iPhone`}
        title={`Install ${app.name} on iOS`}
        leading={<PlatformIcon platform="ios" size={22} />}
      >
        <p className="ds-modal-lead">
          Choose how to distribute or install — paid Apple account, free with a Mac, or no account
          needed.
        </p>

        {!previewMode ? (
          <InstallOptionRow
            step="1"
            icon={<PlatformIcon platform="testflight" size={21} />}
            title="TestFlight"
            badge="Recommended · $99/yr"
            badgeTone="recommended"
            subtitle="Apple Developer ($99/yr) · Official beta invites & automatic OTA updates"
            action={
              storeUrl ? (
                <button
                  type="button"
                  className="ds-btn ds-primary-pill ds-pill-sm"
                  onClick={() => void openExternalUrl(storeUrl)}
                >
                  <span>Open</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="ds-btn ds-secondary-pill ds-pill-sm"
                  onClick={handleStoreSetup}
                >
                  <span>Setup</span>
                </button>
              )
            }
          />
        ) : null}

        <InstallOptionRow
          step={previewMode ? '1' : '2'}
          icon={<PlatformIcon platform="macos" size={20} />}
          title="Have a Mac? Install Disposabl app"
          badge="Free"
          subtitle={
            IS_MACOS
              ? 'Sign & install to your iPhone over Wi-Fi or USB with a free Apple ID'
              : 'Install Disposabl for Mac to sign & install to iPhone over Wi-Fi or USB'
          }
          action={
            <button
              type="button"
              className={`ds-btn ${IS_MACOS && onOpenNearby ? 'ds-primary-pill' : 'ds-secondary-pill'} ds-pill-sm`}
              onClick={handleMacOption}
            >
              <span>{IS_MACOS && onOpenNearby ? 'Install Nearby' : 'Get Mac App'}</span>
            </button>
          }
        />

        <InstallOptionRow
          step={previewMode ? '2' : '3'}
          icon={<Glyph name="bolt" size={19} color="var(--ds-emerald)" />}
          title="AppDrop"
          badge="No Mac · Free"
          subtitle="Install on iPhone without a Mac or paid Apple Developer account"
          action={
            <button
              type="button"
              className="ds-btn ds-secondary-pill ds-pill-sm"
              onClick={() => void openExternalUrl(APPDROP_URL)}
            >
              <span>Open AppDrop</span>
            </button>
          }
        />

        <QrInstallHero
          title="Direct IPA File & QR"
          badge="No account · .ipa"
          icon={<Glyph name="download" size={15} color="var(--ds-ink-secondary)" />}
          description="Download the raw .ipa file or scan the QR code to share, upload to AppDrop, or sign with Xcode."
          url={binaryUrl}
          qrSize={112}
          downloadLabel="Download IPA"
          copyAriaLabel="Copy IPA download link"
          onCopy={() => {
            void copyText(binaryUrl)
            hapticSelection()
            showToast('IPA link copied', 'success')
          }}
        />
      </ModalShell>
    )
  }

  return (
    <ModalShell
      open={open}
      onOpenChange={onOpenChange}
      ariaLabel={`Download and install ${app.name} on Android`}
      title={`Install ${app.name} on Android`}
      leading={<PlatformIcon platform="android" size={22} />}
    >
      <p className="ds-modal-lead">
        Distribute via Google Play or install the .apk directly — no account required.
      </p>

      {!previewMode ? (
        <InstallOptionRow
          step="1"
          icon={<PlatformIcon platform="google-play" size={21} />}
          title="Google Play"
          badge="Recommended · $25 one-time"
          badgeTone="recommended"
          subtitle="Google Play Console ($25 one-time) · Testing track & automatic OTA updates"
          action={
            storeUrl ? (
              <button
                type="button"
                className="ds-btn ds-primary-pill ds-pill-sm"
                onClick={() => void openExternalUrl(storeUrl)}
              >
                <span>Open</span>
              </button>
            ) : (
              <button
                type="button"
                className="ds-btn ds-secondary-pill ds-pill-sm"
                onClick={handleStoreSetup}
              >
                <span>Setup</span>
              </button>
            )
          }
        />
      ) : null}

      <QrInstallHero
        step={previewMode ? '1' : '2'}
        title="Direct Install APK or QR Code"
        badge="Free · No account"
        icon={<Glyph name="qr" size={16} color="var(--ds-emerald)" />}
        description="Scan on your Android phone or download the .apk directly to install and share immediately."
        url={binaryUrl}
        qrSize={124}
        downloadLabel="Download APK"
        copyAriaLabel="Copy APK download link"
        onCopy={() => {
          void copyText(binaryUrl)
          hapticSelection()
          showToast('APK link copied', 'success')
        }}
      />

      <InstallOptionRow
        step={previewMode ? '2' : '3'}
        icon={<PlatformIcon platform="macos" size={20} />}
        title="Have a Mac? Install Disposabl app"
        badge="Free"
        subtitle={
          IS_MACOS
            ? '1-click Wi-Fi & USB install to nearby Android devices'
            : 'Install Disposabl for Mac for 1-click Wi-Fi & USB ADB installs'
        }
        action={
          <button
            type="button"
            className="ds-btn ds-secondary-pill ds-pill-sm"
            onClick={handleMacOption}
          >
            <span>{IS_MACOS && onOpenNearby ? 'Install Nearby' : 'Get Mac App'}</span>
          </button>
        }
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
    if (effectiveTarget === 'web') {
      const dep = app.deployments.find((d) => d.platform === 'web' && d.url)
      return dep?.url || `https://${app.slug}.disposabl.xyz`
    }
    return resolveBinaryArtifactUrl(app, effectiveTarget)
  }, [app, effectiveTarget])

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
