import { One } from 'one'
import * as UI from 'one/ui'
import { useCallback, useEffect, useMemo, useState } from 'react'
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
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('')
  const [selectedIdentityId, setSelectedIdentityId] = useState<string>('')
  const [phase, setPhase] = useState<InstallPhase>('idle')
  const [statusMessage, setStatusMessage] = useState<string>('')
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
      if (matching.length > 0) {
        setSelectedDeviceId((prev) =>
          matching.some((d) => d.id === prev) ? prev : matching[0]!.id,
        )
      }
      if (result.identities.length > 0) {
        setSelectedIdentityId((prev) =>
          result.identities.some((id) => id.id === prev) ? prev : result.identities[0]!.id,
        )
      }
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
    if (filteredDevices.length > 0 && !filteredDevices.some((d) => d.id === selectedDeviceId)) {
      setSelectedDeviceId(filteredDevices[0]!.id)
    }
  }, [filteredDevices, selectedDeviceId])

  const identities: LocalSigningIdentity[] = scan?.identities ?? []
  const artifactUrl =
    platform === 'ios'
      ? iosUrl || `https://${app.slug}.disposabl.dev/download?platform=ios`
      : androidUrl || `https://${app.slug}.disposabl.dev/download?platform=android`

  const hasBothPlatforms =
    (Boolean(iosUrl) || app.platforms.includes('ios')) &&
    (Boolean(androidUrl) || app.platforms.includes('android'))

  const handleInstall = async () => {
    if (
      !selectedDeviceId ||
      phase === 'downloading' ||
      phase === 'signing' ||
      phase === 'installing'
    )
      return
    One.Haptics.impact('medium')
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
      if (res.ok) {
        setPhase('done')
        setStatusMessage(res.message)
        One.Haptics.notification('success')
        showToast(`Installed ${app.name}`, 'success')
      } else {
        setPhase('error')
        setStatusMessage(res.message)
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

  const busy = phase === 'downloading' || phase === 'signing' || phase === 'installing'
  const selectedDevice = filteredDevices.find((d) => d.id === selectedDeviceId) ?? null

  return (
    <UI.Dialog.Root open onOpenChange={onOpenChange}>
      <UI.Dialog.Backdrop className="ds-dialog-backdrop" />
      <UI.Dialog.Viewport className="ds-dialog-viewport">
        <UI.Dialog.Popup
          className="ds-dialog-popup"
          aria-label={`Install ${app.name} to nearby device`}
          style={{ width: 'min(500px, 100%)', gap: 16 }}
        >
          {/* Minimal Header */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
              <span
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 10,
                  backgroundColor: 'var(--ds-surface-2)',
                  border: '1px solid var(--ds-border)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <Glyph name="device-install" size={16} />
              </span>
              <div style={{ minWidth: 0 }}>
                <UI.Dialog.Title
                  style={{
                    margin: 0,
                    fontSize: 16.5,
                    fontWeight: 700,
                    letterSpacing: '-0.02em',
                    fontFamily: 'var(--app-font-display)',
                  }}
                >
                  Install to Device
                </UI.Dialog.Title>
                <div
                  style={{
                    fontSize: 12,
                    color: 'var(--ds-ink-muted)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {app.name}
                  {branchLabel ? ` · ${branchLabel}` : ' · Production'}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                className="ds-btn ds-ghost-icon"
                aria-label="Rescan nearby devices"
                disabled={scanning || busy}
                onClick={() => void runScan()}
              >
                <Glyph name="refresh" size={14} />
              </button>
              <UI.Dialog.Close className="ds-btn ds-ghost-icon" aria-label="Close">
                <Glyph name="close" size={15} />
              </UI.Dialog.Close>
            </div>
          </div>

          {/* Target OS Picker (when app targets both iOS and Android) */}
          {hasBothPlatforms ? (
            <div
              role="tablist"
              aria-label="Target device OS"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: 4,
                padding: 3,
                borderRadius: 11,
                backgroundColor: 'var(--ds-surface-2)',
              }}
            >
              {(['ios', 'android'] as const).map((p) => {
                const active = platform === p
                return (
                  <button
                    key={p}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className="ds-btn"
                    onClick={() => {
                      One.Haptics.selection()
                      setPlatform(p)
                      setPhase('idle')
                      setStatusMessage('')
                    }}
                    style={{
                      minHeight: 32,
                      borderRadius: 9,
                      backgroundColor: active ? 'var(--ds-surface)' : 'transparent',
                      color: active ? 'var(--ds-ink)' : 'var(--ds-ink-muted)',
                      fontSize: 12.5,
                      fontWeight: 650,
                      gap: 7,
                    }}
                  >
                    <PlatformIcon platform={p} size={14} />
                    <span>{p === 'ios' ? 'iPhone & iPad' : 'Android'}</span>
                  </button>
                )
              })}
            </div>
          ) : null}

          {/* Nearby WiFi / USB Devices Hairline List */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 650,
                  letterSpacing: '0.03em',
                  textTransform: 'uppercase',
                  color: 'var(--ds-ink-muted)',
                }}
              >
                Nearby · WiFi &amp; USB
              </span>
              {scanning ? <DisposablInlineLoader /> : null}
            </div>

            {scanning && !scan ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '16px 4px',
                  borderTop: '1px solid var(--ds-border)',
                  borderBottom: '1px solid var(--ds-border)',
                  color: 'var(--ds-ink-muted)',
                  fontSize: 13,
                }}
              >
                <DisposablInlineLoader />
                <span>Scanning WiFi &amp; USB…</span>
              </div>
            ) : filteredDevices.length === 0 ? (
              <div
                style={{
                  padding: '16px 12px',
                  borderRadius: 12,
                  border: '1px dashed var(--ds-border-strong)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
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
                      className="ds-btn ds-secondary-pill"
                      onClick={() => setWifiPairOpen((v) => !v)}
                      style={{ minHeight: 30, fontSize: 12, padding: '0 10px' }}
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
                        One.Haptics.selection()
                        setSelectedDeviceId(dev.id)
                      }}
                      style={{
                        minHeight: 48,
                        padding: '8px 8px',
                        backgroundColor: selected ? 'var(--ds-selected)' : 'transparent',
                        borderRadius: selected ? 10 : 0,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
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
                            style={{
                              fontSize: 13.5,
                              fontWeight: 650,
                              color: 'var(--ds-ink)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {dev.name}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}>
                            {dev.model}
                            {dev.osVersion ? ` · ${dev.osVersion}` : ''}
                          </div>
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            fontSize: 11,
                            fontWeight: 600,
                            padding: '2px 7px',
                            borderRadius: 999,
                            backgroundColor:
                              dev.transport === 'wifi'
                                ? 'var(--ds-blue-soft)'
                                : 'var(--ds-surface-2)',
                            color:
                              dev.transport === 'wifi'
                                ? 'var(--ds-blue)'
                                : 'var(--ds-ink-secondary)',
                          }}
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

          {/* Android WiFi Pairing Helper */}
          {wifiPairOpen && platform === 'android' ? (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                padding: 12,
                borderRadius: 12,
                backgroundColor: 'var(--ds-surface-2)',
                border: '1px solid var(--ds-border)',
              }}
            >
              <div style={{ display: 'flex', gap: 8 }}>
                <UI.Input
                  aria-label="Android WiFi IP and port"
                  placeholder="192.168.1.42:37123"
                  value={wifiAddr}
                  onValueChange={setWifiAddr}
                  style={{
                    flex: 1,
                    minHeight: 36,
                    padding: '0 10px',
                    borderRadius: 9,
                    backgroundColor: 'var(--ds-surface)',
                    border: '1px solid var(--ds-border)',
                    color: 'var(--ds-ink)',
                    fontSize: 13,
                    fontFamily: 'var(--app-font-mono)',
                  }}
                />
                <UI.Input
                  aria-label="6-digit pairing code"
                  placeholder="123456"
                  value={wifiCode}
                  onValueChange={setWifiCode}
                  style={{
                    width: 108,
                    minHeight: 36,
                    padding: '0 10px',
                    borderRadius: 9,
                    backgroundColor: 'var(--ds-surface)',
                    border: '1px solid var(--ds-border)',
                    color: 'var(--ds-ink)',
                    fontSize: 13,
                    fontFamily: 'var(--app-font-mono)',
                  }}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                <button
                  type="button"
                  className="ds-btn ds-secondary-pill"
                  onClick={() => setWifiPairOpen(false)}
                  style={{ minHeight: 30, fontSize: 12 }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="ds-btn ds-primary-pill"
                  disabled={pairing || !wifiAddr.trim() || !wifiCode.trim()}
                  onClick={() => void handlePairAndroid()}
                  style={{ minHeight: 30, fontSize: 12 }}
                >
                  {pairing ? 'Pairing…' : 'Pair'}
                </button>
              </div>
            </div>
          ) : null}

          {/* Local Apple Signing Identity (iOS only, macOS only) */}
          {platform === 'ios' && scan?.nativeAvailable ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 650,
                  letterSpacing: '0.03em',
                  textTransform: 'uppercase',
                  color: 'var(--ds-ink-muted)',
                }}
              >
                Signing
              </span>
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
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                          <Glyph name="shield" size={14} color="var(--ds-emerald)" />
                          <span
                            style={{
                              fontSize: 12.5,
                              fontWeight: 550,
                              color: 'var(--ds-ink)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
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

          {/* Live Status / Error Feedback */}
          {statusMessage ? (
            <div
              role={phase === 'error' ? 'alert' : 'status'}
              style={{
                padding: '10px 12px',
                borderRadius: 11,
                fontSize: 12.5,
                lineHeight: 1.45,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                backgroundColor:
                  phase === 'error'
                    ? 'var(--ds-error-soft)'
                    : phase === 'done'
                      ? 'var(--ds-emerald-soft)'
                      : 'var(--ds-surface-2)',
                color:
                  phase === 'error'
                    ? 'var(--ds-error)'
                    : phase === 'done'
                      ? 'var(--ds-emerald)'
                      : 'var(--ds-ink-secondary)',
              }}
            >
              {busy ? <DisposablInlineLoader /> : null}
              <span>{statusMessage}</span>
            </div>
          ) : null}

          {/* Footer Actions */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
              paddingTop: 4,
              borderTop: '1px solid var(--ds-border)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                className="ds-btn ds-secondary-pill"
                onClick={() => void One.Linking.open(artifactUrl)}
                style={{ minHeight: 34, fontSize: 12.5 }}
              >
                <Glyph name="download" size={13} />
                <span>{platform === 'ios' ? 'IPA' : 'APK'}</span>
              </button>
              <button
                type="button"
                className="ds-btn ds-ghost-icon"
                aria-label="Copy artifact URL"
                onClick={() => {
                  void One.Clipboard.setString(artifactUrl)
                  One.Haptics.selection()
                  showToast('Build URL copied', 'success')
                }}
              >
                <Glyph name="copy" size={14} />
              </button>
            </div>

            {selectedDevice ? (
              <button
                type="button"
                className="ds-btn ds-primary-pill"
                disabled={busy}
                onClick={() => void handleInstall()}
                style={{ minHeight: 36, padding: '0 16px' }}
              >
                {busy ? <DisposablInlineLoader /> : <Glyph name="device-install" size={14} />}
                <span>
                  {busy
                    ? phase === 'signing'
                      ? 'Signing…'
                      : 'Installing…'
                    : platform === 'ios'
                      ? `Sign & Install`
                      : `Install to ${selectedDevice.name}`}
                </span>
              </button>
            ) : !scan?.nativeAvailable ? (
              <button
                type="button"
                className="ds-btn ds-primary-pill"
                onClick={() => void One.Linking.open('https://www.disposabl.dev/downloads')}
                style={{ minHeight: 36, padding: '0 14px' }}
              >
                <PlatformIcon platform="macos" size={14} />
                <span>Get Mac App</span>
              </button>
            ) : null}
          </div>
        </UI.Dialog.Popup>
      </UI.Dialog.Viewport>
    </UI.Dialog.Root>
  )
}
