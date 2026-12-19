import { Dialog, Input } from 'one/ui'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  copyText,
  hapticImpact,
  hapticNotification,
  hapticSelection,
  openExternalUrl,
} from '../../lib/native'
import {
  installToNearbyDevice,
  pairNearbyAndroidWifi,
  scanNearbyDevices,
  type LocalSigningIdentity,
  type NearbyDevice,
  type NearbyScanResult,
} from '../../lib/nearbyInstaller'
import type { AppItem } from '../../lib/types'
import { DisposablInlineLoader } from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'

type InstallPhase = 'idle' | 'downloading' | 'signing' | 'installing' | 'done' | 'error'

export function NearbyInstallModal({
  open,
  onOpenChange,
  app,
  branchLabel,
  iosUrl,
  androidUrl,
  initialPlatform,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
  branchLabel?: string
  iosUrl?: string
  androidUrl?: string
  initialPlatform?: 'ios' | 'android'
}) {
  const { showToast } = useWorkspace()
  const [platform, setPlatform] = useState<'ios' | 'android'>(
    initialPlatform ?? (iosUrl || app.platforms.includes('ios') ? 'ios' : 'android'),
  )
  const [scanning, setScanning] = useState(false)
  const [scan, setScan] = useState<NearbyScanResult | null>(null)
  const [selectedDeviceId, setSelectedDeviceId] = useState('')
  const [selectedIdentityId, setSelectedIdentityId] = useState('')
  const [phase, setPhase] = useState<InstallPhase>('idle')
  const [statusMessage, setStatusMessage] = useState('')
  const [wifiPairOpen, setWifiPairOpen] = useState(false)
  const [wifiAddr, setWifiAddr] = useState('')
  const [wifiCode, setWifiCode] = useState('')
  const [pairing, setPairing] = useState(false)

  useEffect(() => {
    if (initialPlatform) setPlatform(initialPlatform)
  }, [initialPlatform])

  const runScan = useCallback(async () => {
    setScanning(true)
    setStatusMessage('')
    try {
      const result = await scanNearbyDevices()
      setScan(result)
      const matching = result.devices.filter((d) => d.platform === platform)
      if (matching.length)
        setSelectedDeviceId((prev) =>
          matching.some((d) => d.id === prev) ? prev : matching[0]!.id,
        )
      if (result.identities.length)
        setSelectedIdentityId((prev) =>
          result.identities.some((id) => id.id === prev) ? prev : result.identities[0]!.id,
        )
    } finally {
      setScanning(false)
    }
  }, [platform])

  useEffect(() => {
    if (!open) return
    setPhase('idle')
    setStatusMessage('')
    setWifiPairOpen(false)
    setWifiAddr('')
    setWifiCode('')
    void runScan()
  }, [open, runScan])

  const filteredDevices = useMemo<NearbyDevice[]>(
    () => (scan?.devices ?? []).filter((d) => d.platform === platform),
    [scan?.devices, platform],
  )
  useEffect(() => {
    if (filteredDevices.length && !filteredDevices.some((d) => d.id === selectedDeviceId))
      setSelectedDeviceId(filteredDevices[0]!.id)
  }, [filteredDevices, selectedDeviceId])

  const identities: LocalSigningIdentity[] = scan?.identities ?? []
  const artifactUrl =
    platform === 'ios'
      ? iosUrl || `https://${app.slug}.disposabl.dev/download?platform=ios`
      : androidUrl || `https://${app.slug}.disposabl.dev/download?platform=android`
  const hasBothPlatforms =
    (Boolean(iosUrl) || app.platforms.includes('ios')) &&
    (Boolean(androidUrl) || app.platforms.includes('android'))
  const busy = phase === 'downloading' || phase === 'signing' || phase === 'installing'

  const handleInstall = async () => {
    if (!selectedDeviceId || busy) return
    hapticImpact('medium')
    setPhase('installing')
    setStatusMessage(
      platform === 'ios'
        ? 'Downloading, signing locally, and installing over WiFi / USB…'
        : 'Downloading and installing over WiFi / USB…',
    )
    try {
      const res = await installToNearbyDevice(
        platform,
        selectedDeviceId,
        artifactUrl,
        platform === 'ios' ? selectedIdentityId : '',
      )
      setPhase(res.ok ? 'done' : 'error')
      setStatusMessage(res.message)
      if (res.ok) {
        hapticNotification('success')
        showToast(`Installed ${app.name}`, 'success')
      }
    } catch (err) {
      setPhase('error')
      setStatusMessage(err instanceof Error ? err.message : 'Install failed.')
    }
  }

  const handlePairAndroid = async () => {
    if (pairing || !wifiAddr.trim() || !wifiCode.trim()) return
    setPairing(true)
    setStatusMessage('')
    try {
      const res = await pairNearbyAndroidWifi(wifiAddr, wifiCode)
      setStatusMessage(res.message)
      if (res.ok) {
        setWifiPairOpen(false)
        setWifiAddr('')
        setWifiCode('')
        await runScan()
      }
    } finally {
      setPairing(false)
    }
  }

  if (!open) return null
  const selectedDevice = filteredDevices.find((d) => d.id === selectedDeviceId) ?? null

  return (
    <Dialog.Root open onOpenChange={onOpenChange}>
      <Dialog.Viewport className="ds-dialog-viewport">
        <Dialog.Backdrop className="ds-dialog-backdrop" />
        <Dialog.Popup
          className="ds-dialog-popup"
          aria-label={`Install ${app.name} to nearby device`}
          style={{ width: 'min(500px, 100%)', gap: 16 }}
        >
          <div className="ds-row-between">
            <div className="ds-row" style={{ gap: 10, minWidth: 0 }}>
              <span className="ds-nearby-icon">
                <Glyph name="device-install" size={16} />
              </span>
              <div style={{ minWidth: 0 }}>
                <Dialog.Title
                  className="ds-modal-title"
                  style={{ fontSize: 16.5, fontFamily: 'var(--app-font-display)' }}
                >
                  Install to Device
                </Dialog.Title>
                <div className="ds-truncate" style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                  {app.name}
                  {branchLabel ? ` · ${branchLabel}` : ' · Production'}
                </div>
              </div>
            </div>
            <div className="ds-row" style={{ gap: 4 }}>
              <button
                type="button"
                className="ds-btn ds-ghost-icon"
                aria-label="Rescan nearby devices"
                disabled={scanning || busy}
                onClick={() => void runScan()}
              >
                <Glyph name="refresh" size={14} />
              </button>
              <Dialog.Close className="ds-btn ds-ghost-icon" aria-label="Close">
                <Glyph name="close" size={15} />
              </Dialog.Close>
            </div>
          </div>

          {hasBothPlatforms ? (
            <div role="tablist" aria-label="Target device OS" className="ds-nearby-seg">
              {(['ios', 'android'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  role="tab"
                  aria-selected={platform === p}
                  className="ds-btn ds-nearby-seg-tab"
                  onClick={() => {
                    hapticSelection()
                    setPlatform(p)
                    setPhase('idle')
                    setStatusMessage('')
                  }}
                >
                  <PlatformIcon platform={p} size={14} />
                  <span>{p === 'ios' ? 'iPhone & iPad' : 'Android'}</span>
                </button>
              ))}
            </div>
          ) : null}

          <div className="ds-col">
            <div className="ds-row-between">
              <span className="ds-eyebrow">{'Nearby · WiFi & USB'}</span>
              {scanning ? <DisposablInlineLoader /> : null}
            </div>

            {scanning && !scan ? (
              <div
                className="ds-row"
                style={{
                  gap: 10,
                  padding: '16px 4px',
                  borderTop: '1px solid var(--ds-border)',
                  borderBottom: '1px solid var(--ds-border)',
                  color: 'var(--ds-ink-muted)',
                  fontSize: 13,
                }}
              >
                <DisposablInlineLoader />
                <span>{'Scanning WiFi & USB…'}</span>
              </div>
            ) : !filteredDevices.length ? (
              <div className="ds-nearby-empty">
                <div className="ds-row">
                  <Glyph name="wifi" size={15} color="var(--ds-ink-muted)" />
                  <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--ds-ink)' }}>
                    {scan?.nativeAvailable
                      ? `No ${platform === 'ios' ? 'iOS' : 'Android'} devices found`
                      : 'Disposabl Mac required for direct WiFi / USB signing'}
                  </span>
                </div>
                <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)', lineHeight: 1.45 }}>
                  {scan?.nativeAvailable
                    ? platform === 'ios'
                      ? 'Connect via USB or join the same WiFi network with Developer Mode enabled.'
                      : 'Enable USB or Wireless Debugging on Android, then rescan or pair over WiFi.'
                    : 'Download Disposabl for macOS to discover nearby devices, sign locally, and install in one click.'}
                </span>
                {scan?.nativeAvailable && platform === 'android' ? (
                  <div>
                    <button
                      type="button"
                      className="ds-btn ds-secondary-pill ds-pill-sm"
                      onClick={() => setWifiPairOpen((v) => !v)}
                    >
                      <Glyph name="wifi" size={13} />
                      <span>Pair over WiFi</span>
                    </button>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="ds-row-list">
                {filteredDevices.map((dev) => {
                  const selected = dev.id === selectedDeviceId
                  return (
                    <button
                      key={dev.id}
                      type="button"
                      className="ds-btn ds-app-row"
                      onClick={() => {
                        hapticSelection()
                        setSelectedDeviceId(dev.id)
                      }}
                      style={{
                        minHeight: 48,
                        padding: 8,
                        backgroundColor: selected ? 'var(--ds-selected)' : 'transparent',
                        borderRadius: selected ? 10 : 0,
                      }}
                    >
                      <div className="ds-row" style={{ gap: 10, minWidth: 0 }}>
                        <span
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: 999,
                            flexShrink: 0,
                            backgroundColor: dev.paired ? 'var(--ds-emerald)' : 'var(--ds-amber)',
                          }}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div
                            className="ds-truncate"
                            style={{ fontSize: 13.5, fontWeight: 650, color: 'var(--ds-ink)' }}
                          >
                            {dev.name}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}>
                            {dev.model}
                            {dev.osVersion ? ` · ${dev.osVersion}` : ''}
                          </div>
                        </div>
                      </div>
                      <div className="ds-row" style={{ flexShrink: 0 }}>
                        <span
                          className={`ds-nearby-badge${dev.transport === 'wifi' ? ' is-wifi' : ''}`}
                        >
                          <Glyph name={dev.transport === 'wifi' ? 'wifi' : 'usb'} size={11} />
                          <span>{dev.transport === 'wifi' ? 'WiFi' : 'USB'}</span>
                        </span>
                        {selected ? (
                          <Glyph name="check" size={14} color="var(--ds-emerald)" />
                        ) : null}
                      </div>
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          {wifiPairOpen && platform === 'android' ? (
            <div className="ds-modal-hero" style={{ padding: 12, borderRadius: 12, gap: 8 }}>
              <div className="ds-row">
                <Input
                  aria-label="Android WiFi IP and port"
                  placeholder="192.168.1.42:37123"
                  value={wifiAddr}
                  onValueChange={setWifiAddr}
                  className="ds-nearby-input"
                />
                <Input
                  aria-label="6-digit pairing code"
                  placeholder="123456"
                  value={wifiCode}
                  onValueChange={setWifiCode}
                  className="ds-nearby-input"
                  style={{ flex: 'none', width: 108 }}
                />
              </div>
              <div className="ds-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                <button
                  type="button"
                  className="ds-btn ds-secondary-pill ds-pill-sm"
                  onClick={() => setWifiPairOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="ds-btn ds-primary-pill ds-pill-sm"
                  disabled={pairing || !wifiAddr.trim() || !wifiCode.trim()}
                  onClick={() => void handlePairAndroid()}
                >
                  {pairing ? 'Pairing…' : 'Pair'}
                </button>
              </div>
            </div>
          ) : null}

          {platform === 'ios' && scan?.nativeAvailable ? (
            <div className="ds-col" style={{ gap: 6 }}>
              <span className="ds-eyebrow">Signing</span>
              {identities.length > 0 ? (
                <div className="ds-row-list" style={{ maxHeight: 156, overflowY: 'auto' }}>
                  {identities.map((ident) => {
                    const active = ident.id === selectedIdentityId
                    return (
                      <button
                        key={ident.id}
                        type="button"
                        className="ds-btn ds-app-row"
                        onClick={() => setSelectedIdentityId(ident.id)}
                        style={{
                          minHeight: 42,
                          padding: '7px 8px',
                          backgroundColor: active ? 'var(--ds-selected)' : 'transparent',
                          borderRadius: active ? 9 : 0,
                        }}
                      >
                        <div className="ds-row" style={{ minWidth: 0 }}>
                          <Glyph name="shield" size={14} color="var(--ds-emerald)" />
                          <span
                            className="ds-truncate"
                            style={{ fontSize: 12.5, fontWeight: 550, color: 'var(--ds-ink)' }}
                          >
                            {ident.label}
                          </span>
                        </div>
                        {active ? <Glyph name="check" size={13} color="var(--ds-emerald)" /> : null}
                      </button>
                    )
                  })}
                </div>
              ) : (
                <div
                  style={{
                    fontSize: 12,
                    color: 'var(--ds-ink-muted)',
                    padding: '6px 2px',
                    lineHeight: 1.45,
                  }}
                >
                  No Apple Development certificate detected in Keychain. Open Xcode → Settings →
                  Accounts to sign locally.
                </div>
              )}
            </div>
          ) : null}

          {statusMessage ? (
            <div
              role={phase === 'error' ? 'alert' : 'status'}
              className={`ds-nearby-status${phase === 'error' ? ' is-error' : phase === 'done' ? ' is-done' : ''}`}
            >
              {busy ? <DisposablInlineLoader /> : null}
              <span>{statusMessage}</span>
            </div>
          ) : null}

          <div
            className="ds-row-between"
            style={{ flexWrap: 'wrap', paddingTop: 4, borderTop: '1px solid var(--ds-border)' }}
          >
            <div className="ds-row" style={{ gap: 6 }}>
              <button
                type="button"
                className="ds-btn ds-secondary-pill"
                onClick={() => void openExternalUrl(artifactUrl)}
                style={{ fontSize: 12.5 }}
              >
                <Glyph name="download" size={13} />
                <span>{platform === 'ios' ? 'IPA' : 'APK'}</span>
              </button>
              <button
                type="button"
                className="ds-btn ds-ghost-icon"
                aria-label="Copy artifact URL"
                onClick={() => {
                  void copyText(artifactUrl)
                  hapticSelection()
                  showToast('Build URL copied', 'success')
                }}
              >
                <Glyph name="copy" size={14} />
              </button>
            </div>
            {selectedDevice ? (
              <button
                type="button"
                className="ds-btn ds-primary-pill ds-pill-md"
                disabled={busy}
                onClick={() => void handleInstall()}
                style={{ padding: '0 16px' }}
              >
                {busy ? <DisposablInlineLoader /> : <Glyph name="device-install" size={14} />}
                <span>
                  {busy
                    ? phase === 'signing'
                      ? 'Signing…'
                      : 'Installing…'
                    : platform === 'ios'
                      ? 'Sign & Install'
                      : `Install to ${selectedDevice.name}`}
                </span>
              </button>
            ) : !scan?.nativeAvailable ? (
              <button
                type="button"
                className="ds-btn ds-primary-pill ds-pill-md"
                onClick={() => void openExternalUrl('https://www.disposabl.dev/downloads')}
              >
                <PlatformIcon platform="macos" size={14} />
                <span>Get Mac App</span>
              </button>
            ) : null}
          </div>
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}
