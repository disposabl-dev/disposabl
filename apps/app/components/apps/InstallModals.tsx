import { ModalClose, Segmented } from '@disposabl/kit/client/ui'
import { One, platform } from 'one'
import { Dialog } from 'one/ui'
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { resolveBinaryArtifactUrl, resolveStoreUrl } from '../../lib/appDistribution'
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
    <Dialog.Root open presentation="adaptive" onOpenChange={onOpenChange}>
      <Dialog.Viewport>
        <Dialog.Backdrop className="ds-dialog-backdrop" />
        <Dialog.Popup className="ds-dialog-popup" aria-label={ariaLabel}>
          <div className="ds-row-between">
            <div className="ds-row" style={{ gap: 10, minWidth: 0 }}>
              {leading}
              <Dialog.Title className="ds-modal-title ds-truncate">{title}</Dialog.Title>
            </div>
            <ModalClose onClose={() => onOpenChange(false)} label="Close" />
          </div>
          {children}
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}

function InstallChoiceCard({
  selected,
  onSelect,
  onKeyDown,
  radioRef,
  title,
  badge,
  subtitle,
}: {
  selected: boolean
  onSelect: () => void
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void
  radioRef: (el: HTMLButtonElement | null) => void
  title: string
  badge: string
  subtitle: string
}) {
  return (
    <div className={`ds-install-choice${selected ? ' is-selected' : ''}`}>
      <button
        ref={radioRef}
        type="button"
        role="radio"
        aria-checked={selected}
        tabIndex={selected ? 0 : -1}
        className="ds-btn ds-install-choice-head"
        onKeyDown={onKeyDown}
        onClick={() => {
          hapticSelection()
          onSelect()
        }}
      >
        <span className={`ds-radio-dot${selected ? ' is-checked' : ''}`} aria-hidden="true" />
        <div className="ds-col" style={{ minWidth: 0, flex: 1, gap: 2, textAlign: 'left' }}>
          <div className="ds-row-between" style={{ gap: 8 }}>
            <span style={{ fontSize: 14.5, fontWeight: 650, color: 'var(--ds-ink)' }}>{title}</span>
            <span className="ds-modal-badge is-muted">{badge}</span>
          </div>
          <span style={{ fontSize: 12.5, lineHeight: 1.4, color: 'var(--ds-ink-secondary)' }}>
            {subtitle}
          </span>
        </div>
      </button>
    </div>
  )
}

type InstallChoiceId = 'direct' | 'mac' | 'store'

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
  const [choice, setChoice] = useState<InstallChoiceId>(() =>
    IS_MACOS && onOpenNearby ? 'mac' : isIos ? 'mac' : 'direct',
  )
  const [iosStage, setIosStage] = useState<'ask' | 'mac' | 'nomac'>(() =>
    IS_MACOS && onOpenNearby ? 'mac' : 'ask',
  )
  const radioRefs = useRef<Partial<Record<InstallChoiceId, HTMLButtonElement | null>>>({})
  const availableChoices: readonly InstallChoiceId[] = previewMode
    ? ['direct', 'mac']
    : ['direct', 'mac', 'store']
  const effectiveChoice: InstallChoiceId = previewMode && choice === 'store' ? 'direct' : choice

  const handleRadioKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const idx = availableChoices.indexOf(effectiveChoice)
    if (idx < 0) return
    let nextIdx = -1
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      nextIdx = (idx + 1) % availableChoices.length
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + availableChoices.length) % availableChoices.length
    } else if (event.key === 'Home') {
      nextIdx = 0
    } else if (event.key === 'End') {
      nextIdx = availableChoices.length - 1
    }
    if (nextIdx >= 0) {
      event.preventDefault()
      const nextId = availableChoices[nextIdx]!
      hapticSelection()
      setChoice(nextId)
      radioRefs.current[nextId]?.focus()
    }
  }

  if (IS_STORE_MOBILE) {
    return (
      <ModalShell
        open={open}
        onOpenChange={onOpenChange}
        ariaLabel={isIos ? `${app.name} on App Store & TestFlight` : `${app.name} on Google Play`}
        title={isIos ? 'TestFlight & App Store' : 'Google Play'}
        leading={<PlatformIcon platform={kind} size={22} />}
      >
        <p className="ds-modal-lead">
          {storeUrl
            ? isIos
              ? 'Open this release in TestFlight or the App Store.'
              : 'Open this release on Google Play.'
            : isIos
              ? 'Publish this app to TestFlight or the App Store to install on iPhone.'
              : 'Publish this app to Google Play to install on Android.'}
        </p>
        <button
          type="button"
          className="ds-btn ds-coral-pill"
          style={{ width: '100%', minHeight: 44 }}
          onClick={() => {
            onOpenChange(false)
            if (storeUrl) {
              void openExternalUrl(storeUrl)
            } else if (onOpenPublish) {
              onOpenPublish(isIos ? 'apple' : 'play')
            }
          }}
        >
          <span>
            {storeUrl
              ? isIos
                ? 'Open TestFlight'
                : 'Open Google Play'
              : isIos
                ? 'Set up App Store'
                : 'Set up Google Play'}
          </span>
          <Glyph name={storeUrl ? 'external' : 'chevron-right'} size={14} />
        </button>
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
        ? 'Open Publish to connect your Apple Developer account'
        : 'Open Publish to connect Google Play',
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
        ariaLabel={`Install ${app.name} on iPhone`}
        title="Install on iPhone"
        leading={<PlatformIcon platform="ios" size={22} />}
      >
        {iosStage === 'ask' ? (
          <div className="ds-col" style={{ gap: 12 }}>
            <p className="ds-modal-lead">Have a Mac?</p>
            <div className="ds-col" style={{ gap: 8 }}>
              <button
                type="button"
                className="ds-btn ds-install-choice is-selected"
                style={{ padding: 14, justifyContent: 'space-between', textAlign: 'left' }}
                onClick={() => {
                  hapticSelection()
                  setIosStage('mac')
                }}
              >
                <div className="ds-col" style={{ gap: 2, minWidth: 0, flex: 1 }}>
                  <span style={{ fontSize: 14.5, fontWeight: 600, color: 'var(--ds-ink)' }}>
                    Yes, I have a Mac
                  </span>
                  <span style={{ fontSize: 12.5, color: 'var(--ds-ink-secondary)' }}>
                    Install with Disposabl Desktop over Wi-Fi or USB.
                  </span>
                </div>
                <Glyph name="chevron-right" size={15} color="var(--ds-ink-muted)" />
              </button>
              <button
                type="button"
                className="ds-btn ds-install-choice"
                style={{ padding: 14, justifyContent: 'space-between', textAlign: 'left' }}
                onClick={() => {
                  hapticSelection()
                  setIosStage('nomac')
                }}
              >
                <div className="ds-col" style={{ gap: 2, minWidth: 0, flex: 1 }}>
                  <span style={{ fontSize: 14.5, fontWeight: 600, color: 'var(--ds-ink)' }}>
                    No Mac
                  </span>
                  <span style={{ fontSize: 12.5, color: 'var(--ds-ink-secondary)' }}>
                    Download the IPA and install with AppDrop.
                  </span>
                </div>
                <Glyph name="chevron-right" size={15} color="var(--ds-ink-muted)" />
              </button>
            </div>
            {storeUrl ? (
              <button
                type="button"
                className="ds-btn ds-secondary-pill"
                style={{ width: '100%', minHeight: 42 }}
                onClick={() => void openExternalUrl(storeUrl)}
              >
                <span>Open TestFlight</span>
                <Glyph name="external" size={14} />
              </button>
            ) : !previewMode && onOpenPublish ? (
              <button
                type="button"
                className="ds-btn ds-secondary-pill"
                style={{ width: '100%', minHeight: 40 }}
                onClick={handleStoreSetup}
              >
                <span>Set up TestFlight & App Store</span>
                <Glyph name="chevron-right" size={14} />
              </button>
            ) : null}
          </div>
        ) : iosStage === 'mac' ? (
          <div className="ds-col" style={{ gap: 12 }}>
            <div className="ds-row-between">
              <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--ds-ink)' }}>
                {IS_MACOS && onOpenNearby ? 'Install from this Mac' : 'Disposabl for Mac'}
              </span>
              <button
                type="button"
                className="ds-btn ds-secondary-pill ds-pill-sm"
                onClick={() => setIosStage('ask')}
              >
                Back
              </button>
            </div>
            <p className="ds-modal-lead">
              Sign locally with a free Apple ID and install over Wi-Fi or USB.
            </p>
            <button
              type="button"
              className="ds-btn ds-coral-pill"
              style={{ width: '100%', minHeight: 44 }}
              onClick={handleMacOption}
            >
              <span>
                {IS_MACOS && onOpenNearby ? 'Install to nearby device' : 'Get Disposabl for Mac'}
              </span>
              <Glyph name={IS_MACOS && onOpenNearby ? 'chevron-right' : 'external'} size={14} />
            </button>
          </div>
        ) : (
          <div className="ds-col" style={{ gap: 12 }}>
            <div className="ds-row-between">
              <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--ds-ink)' }}>
                Install with AppDrop
              </span>
              <button
                type="button"
                className="ds-btn ds-secondary-pill ds-pill-sm"
                onClick={() => setIosStage('ask')}
              >
                Back
              </button>
            </div>
            <div
              className="ds-modal-hero"
              style={{ flexDirection: 'row', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}
            >
              <QrVectorView value={binaryUrl} size={108} />
              <div className="ds-col" style={{ flex: 1, minWidth: 150, gap: 8 }}>
                <span
                  style={{ fontSize: 12.5, lineHeight: 1.45, color: 'var(--ds-ink-secondary)' }}
                >
                  Download the build file, then upload it on AppDrop to install on your iPhone.
                </span>
                <div className="ds-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="ds-btn ds-secondary-pill ds-pill-sm"
                    onClick={() => void openExternalUrl(binaryUrl)}
                  >
                    <Glyph name="download" size={13} />
                    <span>Download IPA</span>
                  </button>
                  <button
                    type="button"
                    className="ds-btn ds-secondary-pill ds-pill-sm"
                    aria-label="Copy install link"
                    onClick={() => {
                      void copyText(binaryUrl)
                      hapticSelection()
                      showToast('Install link copied', 'success')
                    }}
                  >
                    <Glyph name="copy" size={13} />
                    <span>Copy link</span>
                  </button>
                </div>
              </div>
            </div>
            <button
              type="button"
              className="ds-btn ds-coral-pill"
              style={{ width: '100%', minHeight: 44 }}
              onClick={() => void openExternalUrl(APPDROP_URL)}
            >
              <span>Open AppDrop</span>
              <Glyph name="external" size={14} />
            </button>
          </div>
        )}
      </ModalShell>
    )
  }

  const handlePrimaryAction = () => {
    hapticSelection()
    if (effectiveChoice === 'direct') {
      void openExternalUrl(binaryUrl)
      return
    }
    if (effectiveChoice === 'mac') {
      handleMacOption()
      return
    }
    if (storeUrl) void openExternalUrl(storeUrl)
    else handleStoreSetup()
  }

  const primaryLabel =
    effectiveChoice === 'direct'
      ? 'Download for Android'
      : effectiveChoice === 'mac'
        ? IS_MACOS && onOpenNearby
          ? 'Install to nearby device'
          : 'Get Disposabl for Mac'
        : storeUrl
          ? 'Open Google Play'
          : 'Set up Google Play'

  return (
    <ModalShell
      open={open}
      onOpenChange={onOpenChange}
      ariaLabel={`Install ${app.name} on Android`}
      title="Install on Android"
      leading={<PlatformIcon platform="android" size={22} />}
    >
      <p className="ds-modal-lead">Download directly or scan the QR code on your Android phone.</p>

      <div
        className="ds-modal-hero"
        style={{ flexDirection: 'row', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}
      >
        <QrVectorView value={binaryUrl} size={108} />
        <div className="ds-col" style={{ flex: 1, minWidth: 150, gap: 8 }}>
          <span style={{ fontSize: 12.5, lineHeight: 1.45, color: 'var(--ds-ink-secondary)' }}>
            Sign in with your Disposabl account to download the APK right away.
          </span>
          <div className="ds-row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="ds-btn ds-secondary-pill ds-pill-sm"
              aria-label="Copy install link"
              onClick={() => {
                void copyText(binaryUrl)
                hapticSelection()
                showToast('Install link copied', 'success')
              }}
            >
              <Glyph name="copy" size={13} />
              <span>Copy link</span>
            </button>
          </div>
        </div>
      </div>

      <button
        type="button"
        className="ds-btn ds-coral-pill"
        style={{ width: '100%', minHeight: 44 }}
        onClick={() => {
          hapticSelection()
          void openExternalUrl(binaryUrl)
        }}
      >
        <Glyph name="download" size={15} />
        <span>Download APK</span>
      </button>

      {!previewMode ? (
        <div
          role="radiogroup"
          aria-label="Other install methods"
          className="ds-col"
          style={{ gap: 8 }}
        >
          <InstallChoiceCard
            selected={effectiveChoice === 'direct'}
            onSelect={() => setChoice('direct')}
            onKeyDown={handleRadioKeyDown}
            radioRef={(el) => {
              radioRefs.current.direct = el
            }}
            title="Direct APK"
            badge="Free"
            subtitle="Fastest install — no store account required."
          />
          {IS_MACOS && onOpenNearby ? (
            <InstallChoiceCard
              selected={effectiveChoice === 'mac'}
              onSelect={() => setChoice('mac')}
              onKeyDown={handleRadioKeyDown}
              radioRef={(el) => {
                radioRefs.current.mac = el
              }}
              title="Install from this Mac"
              badge="Free"
              subtitle="One-click Wi-Fi or USB install to nearby Android phones."
            />
          ) : null}
          {storeUrl || onOpenPublish ? (
            <InstallChoiceCard
              selected={effectiveChoice === 'store'}
              onSelect={() => setChoice('store')}
              onKeyDown={handleRadioKeyDown}
              radioRef={(el) => {
                radioRefs.current.store = el
              }}
              title="Google Play"
              badge="$25 once"
              subtitle="Closed testing tracks and public Google Play releases."
            />
          ) : null}
        </div>
      ) : null}

      {effectiveChoice !== 'direct' ? (
        <button
          type="button"
          className="ds-btn ds-secondary-pill"
          style={{ width: '100%', minHeight: 42 }}
          onClick={handlePrimaryAction}
        >
          <span>{primaryLabel}</span>
          <Glyph name="chevron-right" size={14} />
        </button>
      ) : null}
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
      return dep?.url || `https://${app.slug}.disposabl.dev`
    }
    return resolveBinaryArtifactUrl(app, effectiveTarget)
  }, [app, effectiveTarget])

  const handleNativeShare = async () => {
    hapticSelection()
    const items: Array<{ type: 'text' | 'url'; value: string }> = []
    if (app.name.trim()) items.push({ type: 'text', value: app.name.trim() })
    items.push({ type: 'url', value: targetUrl })
    try {
      await One.Share.share(items)
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : ''
      if (code === 'E_SHARE_BUSY') return
      try {
        await copyText(targetUrl)
        showToast('Link copied', 'success')
      } catch {
        showToast('Could not copy link', 'error')
      }
    }
  }

  const shareBody = (
    <div className="ds-col" style={{ alignItems: 'center', gap: 14, paddingBlock: 6 }}>
      <QrVectorView value={targetUrl} size={168} />
      <div
        className="ds-truncate"
        style={{ fontSize: 12.5, color: 'var(--ds-ink-muted)', maxWidth: '100%' }}
      >
        {targetUrl}
      </div>
      <div className="ds-row" style={{ gap: 8, width: '100%' }}>
        <button
          type="button"
          className="ds-btn ds-coral-pill"
          style={{ flex: 1, minHeight: 42 }}
          onClick={() => void handleNativeShare()}
        >
          <Glyph name="share" size={14} />
          <span>Share</span>
        </button>
        <button
          type="button"
          className="ds-btn ds-secondary-pill"
          style={{ minHeight: 42 }}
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
          className="ds-btn ds-icon-circle-sm"
          aria-label="Open link"
          onClick={() => void openExternalUrl(targetUrl)}
        >
          <Glyph name="external" size={15} />
        </button>
      </div>
    </div>
  )

  return (
    <ModalShell
      open={open}
      onOpenChange={onOpenChange}
      ariaLabel={`Share ${app.name}`}
      title={`Share ${app.name}`}
    >
      {!IS_STORE_MOBILE ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Segmented
            aria-label="Choose link platform"
            value={target}
            options={[
              { value: 'web', label: 'Web' },
              { value: 'ios', label: 'iPhone' },
              { value: 'android', label: 'Android' },
            ]}
            onChange={(next) => setTarget(next)}
          />
          {shareBody}
        </div>
      ) : (
        shareBody
      )}
    </ModalShell>
  )
}
