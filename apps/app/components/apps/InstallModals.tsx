import { One, platform } from 'one'
import { Dialog, Tabs } from 'one/ui'
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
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
    <Dialog.Root open presentation="adaptive" onOpenChange={onOpenChange}>
      <Dialog.Viewport>
        <Dialog.Backdrop className="ds-dialog-backdrop" />
        <Dialog.Popup className="ds-dialog-popup" aria-label={ariaLabel}>
          <div className="ds-row-between">
            <div className="ds-row" style={{ gap: 10, minWidth: 0 }}>
              {leading}
              <Dialog.Title className="ds-modal-title ds-truncate">{title}</Dialog.Title>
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
  const handoffUrl = browserInstallUrl(app.slug, kind)
  const [choice, setChoice] = useState<InstallChoiceId>(() =>
    IS_MACOS && onOpenNearby ? 'mac' : 'direct',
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
        ariaLabel={`Install ${app.name} on ${isIos ? 'iPhone' : 'Android'}`}
        title={isIos ? 'Install on iPhone' : 'Install on Android'}
        leading={<PlatformIcon platform={kind} size={22} />}
      >
        <p className="ds-modal-lead">
          Open in your browser to choose how to install on your phone.
        </p>
        <button
          type="button"
          className="ds-btn ds-coral-pill"
          style={{ width: '100%', minHeight: 44 }}
          onClick={() => {
            onOpenChange(false)
            void openExternalUrl(handoffUrl)
          }}
        >
          <span>Open in browser</span>
          <Glyph name="external" size={14} />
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

  const handlePrimaryAction = () => {
    hapticSelection()
    if (effectiveChoice === 'direct') {
      void openExternalUrl(isIos ? APPDROP_URL : binaryUrl)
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
      ? isIos
        ? 'Open AppDrop'
        : 'Download for Android'
      : effectiveChoice === 'mac'
        ? IS_MACOS && onOpenNearby
          ? 'Install to nearby device'
          : 'Get Disposabl for Mac'
        : storeUrl
          ? isIos
            ? 'Open TestFlight'
            : 'Open Google Play'
          : isIos
            ? 'Set up App Store'
            : 'Set up Google Play'

  return (
    <ModalShell
      open={open}
      onOpenChange={onOpenChange}
      ariaLabel={`Install ${app.name} on ${isIos ? 'iPhone' : 'Android'}`}
      title={`Install on ${isIos ? 'iPhone' : 'Android'}`}
      leading={<PlatformIcon platform={kind} size={22} />}
    >
      <p className="ds-modal-lead">
        {isIos
          ? 'Pick how you want to put this app on your iPhone.'
          : 'Pick how you want to put this app on your Android phone.'}
      </p>

      <div role="radiogroup" aria-label="Install method" className="ds-col" style={{ gap: 8 }}>
        <InstallChoiceCard
          selected={effectiveChoice === 'direct'}
          onSelect={() => setChoice('direct')}
          onKeyDown={handleRadioKeyDown}
          radioRef={(el) => {
            radioRefs.current.direct = el
          }}
          title={isIos ? 'No Mac needed' : 'Direct install'}
          badge="Free"
          subtitle={
            isIos
              ? 'Download the app package and install straight from your browser with AppDrop.'
              : 'Scan with your phone camera or download directly — no store account required.'
          }
        />

        <InstallChoiceCard
          selected={effectiveChoice === 'mac'}
          onSelect={() => setChoice('mac')}
          onKeyDown={handleRadioKeyDown}
          radioRef={(el) => {
            radioRefs.current.mac = el
          }}
          title="With your Mac"
          badge="Free"
          subtitle={
            isIos
              ? 'Sign and install over Wi-Fi or USB with a free Apple ID using Disposabl for Mac.'
              : 'One-click Wi-Fi or USB install to nearby Android phones from Disposabl for Mac.'
          }
        />

        {!previewMode ? (
          <InstallChoiceCard
            selected={effectiveChoice === 'store'}
            onSelect={() => setChoice('store')}
            onKeyDown={handleRadioKeyDown}
            radioRef={(el) => {
              radioRefs.current.store = el
            }}
            title={isIos ? 'App Store & TestFlight' : 'Google Play'}
            badge={isIos ? '$99/yr' : '$25 once'}
            subtitle={
              isIos
                ? 'Official beta testing, automatic background updates, and public App Store releases.'
                : 'Closed testing tracks, automatic updates, and public Google Play releases.'
            }
          />
        ) : null}
      </div>

      {effectiveChoice === 'direct' ? (
        <div
          className="ds-modal-hero"
          style={{ flexDirection: 'row', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}
        >
          <QrVectorView value={binaryUrl} size={108} />
          <div className="ds-col" style={{ flex: 1, minWidth: 150, gap: 8 }}>
            <span style={{ fontSize: 12.5, lineHeight: 1.45, color: 'var(--ds-ink-secondary)' }}>
              {isIos
                ? 'Download the build file or copy its link to upload in AppDrop.'
                : 'Scan this QR code on your Android phone to install right away.'}
            </span>
            <div className="ds-row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {isIos ? (
                <button
                  type="button"
                  className="ds-btn ds-secondary-pill ds-pill-sm"
                  onClick={() => void openExternalUrl(binaryUrl)}
                >
                  <Glyph name="download" size={13} />
                  <span>Download build</span>
                </button>
              ) : null}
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
      ) : null}

      <button
        type="button"
        className="ds-btn ds-coral-pill"
        style={{ width: '100%', minHeight: 44, marginTop: 4 }}
        onClick={handlePrimaryAction}
      >
        <span>{primaryLabel}</span>
        <Glyph name="chevron-right" size={14} />
      </button>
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
        <Tabs.Root
          value={target}
          onValueChange={(next) => {
            hapticSelection()
            setTarget(next as 'web' | 'ios' | 'android')
          }}
          style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
        >
          <Tabs.List aria-label="Choose link platform" className="ds-modal-seg">
            {(
              [
                { id: 'web', label: 'Web' },
                { id: 'ios', label: 'iPhone' },
                { id: 'android', label: 'Android' },
              ] as const
            ).map((opt) => (
              <Tabs.Tab key={opt.id} value={opt.id} className="ds-btn ds-modal-seg-tab">
                <PlatformIcon platform={opt.id} size={15} />
                <span>{opt.label}</span>
              </Tabs.Tab>
            ))}
          </Tabs.List>
          <Tabs.Panel value={target}>{shareBody}</Tabs.Panel>
        </Tabs.Root>
      ) : (
        shareBody
      )}
    </ModalShell>
  )
}
