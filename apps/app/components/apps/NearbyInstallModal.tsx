import { platform as currentPlatform } from 'one'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  hapticImpact,
  hapticNotification,
  hapticSelection,
  openExternalUrl,
} from '../../lib/native'
import {
  installToNearbyDevice,
  pairNearbyAndroidWifi,
  scanNearbyDevices,
  type NearbyScanResult,
} from '../../lib/nearbyInstaller'
import type { AppItem } from '../../lib/types'
import { cn } from '../../lib/utils'
import { DisposablInlineLoader } from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'
import { ModalShell } from '../shared/ModalShell'
import { ActionBtn, IconBtn, useCopyToast } from '../shared/SettingRow'
import { useWorkspaceActions } from '../shell/WorkspaceContext'
import { Badge } from '../ui/badge'
import { Input } from '../ui/input'
import { Segmented } from '../ui/segmented'

type Phase = 'idle' | 'downloading' | 'signing' | 'installing' | 'done' | 'error'

const PickRow = (p: {
  selected: boolean
  compact?: boolean
  onClick: () => void
  children: ReactNode
}) => (
  <button
    type="button"
    onClick={p.onClick}
    className={cn(
      'flex w-full cursor-pointer items-center justify-between gap-2 border-0 text-left hover:bg-accent',
      p.compact ? 'min-h-10 px-2 py-1.5' : 'min-h-12 p-2',
      p.selected ? 'rounded-lg bg-muted' : 'bg-transparent',
    )}
  >
    {p.children}
  </button>
)

export function NearbyInstallModal(p: {
  open: boolean
  onOpenChange: (o: boolean) => void
  app: AppItem
  branchLabel?: string
  iosUrl?: string
  androidUrl?: string
  initialPlatform?: 'ios' | 'android'
}) {
  const { showToast } = useWorkspaceActions()
  const copy = useCopyToast()
  const [plat, setPlat] = useState<'ios' | 'android'>(
    p.initialPlatform ?? (p.iosUrl || p.app.platforms.includes('ios') ? 'ios' : 'android'),
  )
  const [scanning, setScanning] = useState(false)
  const [scan, setScan] = useState<NearbyScanResult | null>(null)
  const [deviceId, setDeviceId] = useState('')
  const [identityId, setIdentityId] = useState('')
  const [phase, setPhase] = useState<Phase>('idle')
  const [msg, setMsg] = useState('')
  const [wifi, setWifi] = useState({ open: false, addr: '', code: '', busy: false })

  useEffect(() => {
    if (p.initialPlatform) setPlat(p.initialPlatform)
  }, [p.initialPlatform])

  const runScan = useCallback(async () => {
    setScanning(true)
    setMsg('')
    try {
      const res = await scanNearbyDevices()
      setScan(res)
      const list = res.devices.filter((d) => d.platform === plat)
      if (list.length) setDeviceId((c) => (list.some((d) => d.id === c) ? c : list[0]!.id))
      if (res.identities.length)
        setIdentityId((c) => (res.identities.some((i) => i.id === c) ? c : res.identities[0]!.id))
    } finally {
      setScanning(false)
    }
  }, [plat])

  useEffect(() => {
    if (!p.open) return
    setPhase('idle')
    setMsg('')
    setWifi({ open: false, addr: '', code: '', busy: false })
    void runScan()
  }, [p.open, runScan])

  const devices = useMemo(
    () => (scan?.devices ?? []).filter((d) => d.platform === plat),
    [scan?.devices, plat],
  )
  useEffect(() => {
    if (devices.length && !devices.some((d) => d.id === deviceId)) setDeviceId(devices[0]!.id)
  }, [devices, deviceId])

  const ids = scan?.identities ?? []
  const url =
    plat === 'ios'
      ? p.iosUrl || `https://${p.app.slug}.disposabl.dev/download?platform=ios`
      : p.androidUrl || `https://${p.app.slug}.disposabl.dev/download?platform=android`
  const hasBoth =
    (Boolean(p.iosUrl) || p.app.platforms.includes('ios')) &&
    (Boolean(p.androidUrl) || p.app.platforms.includes('android'))
  const busy = phase === 'downloading' || phase === 'signing' || phase === 'installing'
  const selected = devices.find((d) => d.id === deviceId) ?? null
  const isNative = Boolean(scan?.nativeAvailable || currentPlatform === 'macos')

  const install = async () => {
    if (!deviceId || busy) return
    hapticImpact('medium')
    setPhase('installing')
    setMsg(
      `Downloading${plat === 'ios' ? ', signing locally,' : ''} and installing over Wi-Fi / USB…`,
    )
    try {
      const res = await installToNearbyDevice(plat, deviceId, url, plat === 'ios' ? identityId : '')
      setPhase(res.ok ? 'done' : 'error')
      setMsg(res.message)
      if (res.ok) {
        hapticNotification('success')
        showToast(`Installed ${p.app.name}`, 'success')
      }
    } catch (e) {
      setPhase('error')
      setMsg(e instanceof Error ? e.message : 'Install failed.')
    }
  }

  const pairAndroid = async () => {
    if (wifi.busy || !wifi.addr.trim() || !wifi.code.trim()) return
    setWifi((w) => ({ ...w, busy: true }))
    setMsg('')
    try {
      const res = await pairNearbyAndroidWifi(wifi.addr, wifi.code)
      setMsg(res.message)
      if (res.ok) {
        setWifi({ open: false, addr: '', code: '', busy: false })
        await runScan()
      }
    } finally {
      setWifi((w) => ({ ...w, busy: false }))
    }
  }

  return (
    <ModalShell
      open={p.open}
      onOpenChange={p.onOpenChange}
      ariaLabel={`Install ${p.app.name} to nearby device`}
      title="Install to device"
      subtitle={`${p.app.name}${p.branchLabel ? ` · ${p.branchLabel}` : ' · Production'}`}
      headerActions={
        <IconBtn
          icon="refresh"
          label="Rescan nearby devices"
          disabled={scanning || busy}
          onClick={() => void runScan()}
        />
      }
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <ActionBtn variant="secondary" onClick={() => void openExternalUrl(url)}>
              <Glyph name="download" size={13} />
              {plat === 'ios' ? 'IPA' : 'APK'}
            </ActionBtn>
            <IconBtn
              icon="copy"
              label="Copy artifact URL"
              onClick={() => copy(url, 'Build URL copied')}
            />
          </div>
          {selected ? (
            <ActionBtn
              variant="default"
              className="px-4"
              disabled={busy}
              onClick={() => void install()}
            >
              {busy ? <DisposablInlineLoader /> : <Glyph name="device-install" size={14} />}
              {busy
                ? phase === 'signing'
                  ? 'Signing…'
                  : 'Installing…'
                : plat === 'ios'
                  ? 'Sign & install'
                  : `Install to ${selected.name}`}
            </ActionBtn>
          ) : !isNative ? (
            <ActionBtn
              variant="default"
              onClick={() => void openExternalUrl('https://www.disposabl.dev/downloads')}
            >
              <PlatformIcon platform="macos" size={14} />
              Get Mac app
            </ActionBtn>
          ) : null}
        </div>
      }
    >
      {hasBoth ? (
        <Segmented<'ios' | 'android'>
          aria-label="Target device OS"
          value={plat}
          onChange={(v) => {
            hapticSelection()
            setPlat(v)
            setPhase('idle')
            setMsg('')
          }}
          options={[
            { value: 'ios', label: 'iPhone & iPad' },
            { value: 'android', label: 'Android' },
          ]}
        />
      ) : null}

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            Nearby · Wi-Fi &amp; USB
          </span>
          {scanning ? <DisposablInlineLoader /> : null}
        </div>
        {scanning && !scan ? (
          <div className="flex items-center gap-2.5 border-y border-border px-1 py-4 text-xs text-muted-foreground">
            <DisposablInlineLoader />
            Scanning Wi-Fi &amp; USB…
          </div>
        ) : !devices.length ? (
          <div className="flex flex-col items-center gap-2 rounded-xl bg-muted px-4 py-5 text-center">
            <div className="flex items-center gap-2">
              <Glyph name="wifi" size={15} color="var(--muted-foreground)" />
              <span className="text-sm font-semibold text-foreground">
                {isNative
                  ? `No ${plat === 'ios' ? 'iOS' : 'Android'} devices found`
                  : 'Disposabl for Mac required for direct Wi-Fi / USB install'}
              </span>
            </div>
            <span className="text-xs leading-relaxed text-muted-foreground">
              {isNative
                ? plat === 'ios'
                  ? 'Connect via USB or join the same Wi-Fi network with Developer Mode enabled.'
                  : 'Enable USB or Wireless Debugging on Android, then rescan or pair over Wi-Fi.'
                : 'Download Disposabl for Mac to discover nearby devices, sign locally, and install in one click.'}
            </span>
            {scan?.nativeAvailable && plat === 'android' ? (
              <ActionBtn
                className="min-h-11 sm:min-h-8"
                onClick={() => setWifi((w) => ({ ...w, open: !w.open }))}
              >
                <Glyph name="wifi" size={13} />
                Pair over Wi-Fi
              </ActionBtn>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col divide-y divide-border border-t border-border">
            {devices.map((dev) => {
              const on = dev.id === deviceId
              return (
                <PickRow
                  key={dev.id}
                  selected={on}
                  onClick={() => {
                    hapticSelection()
                    setDeviceId(dev.id)
                  }}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={cn(
                        'h-2 w-2 shrink-0 rounded-full',
                        dev.paired ? 'bg-success' : 'bg-warning',
                      )}
                    />
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-foreground">
                        {dev.name}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {dev.model}
                        {dev.osVersion ? ` · ${dev.osVersion}` : ''}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Badge variant={dev.transport === 'wifi' ? 'success' : 'secondary'}>
                      <Glyph name={dev.transport === 'wifi' ? 'wifi' : 'usb'} size={11} />
                      {dev.transport === 'wifi' ? 'Wi-Fi' : 'USB'}
                    </Badge>
                    {on ? <Glyph name="check" size={14} /> : null}
                  </div>
                </PickRow>
              )
            })}
          </div>
        )}
      </div>

      {wifi.open && plat === 'android' ? (
        <div className="flex flex-col gap-2 rounded-xl border border-border bg-muted p-3">
          <div className="flex items-center gap-2">
            <Input
              aria-label="Android Wi-Fi IP and port"
              placeholder="192.168.1.42:37123"
              value={wifi.addr}
              onValueChange={(addr) => setWifi((w) => ({ ...w, addr }))}
              className="min-h-9 font-mono text-xs"
            />
            <Input
              aria-label="6-digit pairing code"
              placeholder="123456"
              value={wifi.code}
              onValueChange={(code) => setWifi((w) => ({ ...w, code }))}
              className="min-h-9 w-28 shrink-0 font-mono text-xs"
            />
          </div>
          <div className="flex items-center justify-end gap-1.5">
            <ActionBtn
              className="min-h-11 sm:min-h-8"
              onClick={() => setWifi((w) => ({ ...w, open: false }))}
            >
              Cancel
            </ActionBtn>
            <ActionBtn
              variant="default"
              className="min-h-11 sm:min-h-8"
              disabled={wifi.busy || !wifi.addr.trim() || !wifi.code.trim()}
              onClick={() => void pairAndroid()}
            >
              {wifi.busy ? 'Pairing…' : 'Pair'}
            </ActionBtn>
          </div>
        </div>
      ) : null}

      {plat === 'ios' && scan?.nativeAvailable ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Signing</span>
          {ids.length > 0 ? (
            <div className="flex max-h-40 flex-col divide-y divide-border overflow-y-auto border-t border-border">
              {ids.map((id) => (
                <PickRow
                  key={id.id}
                  compact
                  selected={id.id === identityId}
                  onClick={() => setIdentityId(id.id)}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Glyph name="shield" size={14} color="var(--muted-foreground)" />
                    <span className="truncate text-xs font-medium text-foreground">{id.label}</span>
                  </div>
                  {id.id === identityId ? <Glyph name="check" size={13} /> : null}
                </PickRow>
              ))}
            </div>
          ) : (
            <p className="m-0 px-0.5 py-1.5 text-xs leading-relaxed text-muted-foreground">
              No Apple Development certificate detected in Keychain. Open Xcode → Settings →
              Accounts to sign locally.
            </p>
          )}
        </div>
      ) : null}

      {msg ? (
        <div
          role={phase === 'error' ? 'alert' : 'status'}
          className={cn(
            'flex items-center gap-2 rounded-xl border px-3 py-2.5 text-xs leading-snug',
            phase === 'error'
              ? 'border-destructive/30 bg-destructive/10 text-destructive'
              : phase === 'done'
                ? 'border-transparent bg-success/12 text-success'
                : 'border-border bg-muted text-muted-foreground',
          )}
        >
          {busy ? <DisposablInlineLoader /> : null}
          <span>{msg}</span>
        </div>
      ) : null}
    </ModalShell>
  )
}
