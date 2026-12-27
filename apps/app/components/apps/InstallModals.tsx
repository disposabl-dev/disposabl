import { One, platform } from 'one'
import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { resolveBinaryArtifactUrl, resolveStoreUrl } from '../../lib/appDistribution'
import { copyText, hapticSelection, openExternalUrl } from '../../lib/native'
import { encodeQrVector } from '../../lib/qr'
import type { AppItem } from '../../lib/types'
import { cn } from '../../lib/utils'
import { Glyph, PlatformIcon } from '../design/Icons'
import { ModalShell } from '../shared/ModalShell'
import { ActionBtn, BRAND_BTN, IconBtn, radioDotCls, useCopyToast } from '../shared/SettingRow'
import { useWorkspaceActions } from '../shell/WorkspaceContext'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Segmented } from '../ui/segmented'

const IS_STORE = platform === 'ios' || platform === 'android'
const IS_MAC = platform === 'macos'
const MAC_URL = 'https://www.disposabl.dev/downloads'
const APPDROP_URL = 'https://appdrop.app'
type ChoiceId = 'direct' | 'mac' | 'store'

export function QrVectorView({ value, size = 152 }: { value: string; size?: number }) {
  const qr = useMemo(() => encodeQrVector(value || 'https://www.disposabl.dev'), [value])
  if (!qr) return null
  return (
    <div className="inline-flex items-center justify-center rounded-2xl border border-slate-900/10 bg-white p-3">
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${qr.size} ${qr.size}`}
        fill="none"
        role="img"
        aria-label={`QR code for ${value}`}
        className="block"
      >
        <rect x={0} y={0} width={qr.size} height={qr.size} fill="#ffffff" />
        <path d={qr.path} fill="#0f172a" />
      </svg>
    </div>
  )
}

function MobileInstallModal(p: {
  kind: 'ios' | 'android'
  open: boolean
  onOpenChange: (o: boolean) => void
  app: AppItem
  downloadUrl?: string
  previewMode?: boolean
  onOpenNearby?: () => void
}) {
  const copy = useCopyToast()
  const isIos = p.kind === 'ios'
  const storeUrl = resolveStoreUrl(p.app, p.kind, p.downloadUrl)
  const binUrl = resolveBinaryArtifactUrl(p.app, p.kind, p.downloadUrl)
  const [choice, setChoice] = useState<ChoiceId>(() =>
    IS_MAC && p.onOpenNearby ? 'mac' : 'direct',
  )
  const refs = useRef<Partial<Record<ChoiceId, HTMLButtonElement | null>>>({})
  const canStore = !p.previewMode && Boolean(storeUrl)
  const ids: readonly ChoiceId[] = canStore ? ['direct', 'mac', 'store'] : ['direct', 'mac']
  const active: ChoiceId = !canStore && choice === 'store' ? 'direct' : choice

  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = ids.indexOf(active),
      len = ids.length
    const next =
      e.key === 'ArrowDown' || e.key === 'ArrowRight'
        ? (i + 1) % len
        : e.key === 'ArrowUp' || e.key === 'ArrowLeft'
          ? (i - 1 + len) % len
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? len - 1
              : -1
    if (next < 0) return
    e.preventDefault()
    hapticSelection()
    setChoice(ids[next]!)
    refs.current[ids[next]!]?.focus()
  }

  if (IS_STORE) {
    return (
      <ModalShell
        open={p.open}
        onOpenChange={p.onOpenChange}
        ariaLabel={
          isIos ? `${p.app.name} on App Store & TestFlight` : `${p.app.name} on Google Play`
        }
        title={isIos ? 'TestFlight & App Store' : 'Google Play'}
        leading={<PlatformIcon platform={p.kind} size={22} />}
      >
        <p className="m-0 text-sm leading-relaxed text-muted-foreground">
          {storeUrl
            ? `Open this release ${isIos ? 'in TestFlight or the App Store.' : 'on Google Play.'}`
            : `No ${isIos ? 'TestFlight or App Store' : 'Google Play'} link is available for this build yet.`}
        </p>
        {storeUrl ? (
          <Button
            type="button"
            className={`${BRAND_BTN} min-h-11 w-full sm:min-h-11`}
            onClick={() => {
              p.onOpenChange(false)
              void openExternalUrl(storeUrl)
            }}
          >
            {isIos ? 'Open TestFlight' : 'Open Google Play'}
            <Glyph name="external" size={14} />
          </Button>
        ) : null}
      </ModalShell>
    )
  }

  const opts: ReadonlyArray<readonly [ChoiceId, string, string, string]> = [
    [
      'direct',
      isIos ? (IS_MAC ? 'Direct via AppDrop' : 'No Mac needed') : 'Direct install',
      'Free',
      isIos
        ? 'Download the build and install straight from your browser with AppDrop.'
        : 'Scan with your phone camera or download directly — no store account required.',
    ],
    [
      'mac',
      IS_MAC ? 'Install from this Mac' : 'With your Mac',
      'Free',
      isIos
        ? IS_MAC
          ? 'Sign and install over Wi-Fi or USB to nearby devices directly from this Mac.'
          : 'Sign and install over Wi-Fi or USB with a free Apple ID using Disposabl for Mac.'
        : `One-click Wi-Fi or USB install to nearby Android phones from ${IS_MAC ? 'this Mac' : 'Disposabl for Mac'}.`,
    ],
    ...(canStore
      ? [
          [
            'store',
            isIos ? 'App Store & TestFlight' : 'Google Play',
            isIos ? '$99/yr' : '$25 once',
            isIos
              ? 'Official beta testing, automatic background updates, and public App Store releases.'
              : 'Closed testing tracks, automatic updates, and public Google Play releases.',
          ] as const,
        ]
      : []),
  ]
  const cta =
    active === 'direct'
      ? isIos
        ? 'Open AppDrop'
        : 'Download for Android'
      : active === 'mac'
        ? IS_MAC && p.onOpenNearby
          ? 'Install to nearby device'
          : 'Get Disposabl for Mac'
        : isIos
          ? 'Open TestFlight'
          : 'Open Google Play'
  const runCta = () => {
    hapticSelection()
    if (active === 'direct') return void openExternalUrl(isIos ? APPDROP_URL : binUrl)
    if (active === 'mac') {
      if (IS_MAC && p.onOpenNearby) {
        p.onOpenChange(false)
        p.onOpenNearby()
      } else void openExternalUrl(MAC_URL)
      return
    }
    if (storeUrl) void openExternalUrl(storeUrl)
  }

  return (
    <ModalShell
      open={p.open}
      onOpenChange={p.onOpenChange}
      ariaLabel={`Install ${p.app.name} on ${isIos ? 'iPhone' : 'Android'}`}
      title={`Install on ${isIos ? 'iPhone' : 'Android'}`}
      leading={<PlatformIcon platform={p.kind} size={22} />}
    >
      <p className="m-0 text-sm leading-relaxed text-muted-foreground">
        Pick how you want to put this app on your {isIos ? 'iPhone' : 'Android phone'}.
      </p>
      <div role="radiogroup" aria-label="Install method" className="flex flex-col gap-2">
        {opts.map(([id, title, badge, sub]) => {
          const sel = active === id
          return (
            <div
              key={id}
              className={cn(
                'overflow-hidden rounded-2xl border',
                sel
                  ? 'border-foreground bg-card ring-1 ring-inset ring-foreground/30'
                  : 'border-border bg-muted',
              )}
            >
              <button
                ref={(el) => {
                  refs.current[id] = el
                }}
                type="button"
                role="radio"
                aria-checked={sel}
                tabIndex={sel ? 0 : -1}
                className="flex w-full cursor-pointer items-start gap-3 border-0 bg-transparent px-3.5 py-3 text-left"
                onKeyDown={onKey}
                onClick={() => {
                  hapticSelection()
                  setChoice(id)
                }}
              >
                <span aria-hidden="true" className={cn('mt-0.5', radioDotCls(sel))} />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-foreground">{title}</span>
                    <Badge variant="outline" className="bg-card text-muted-foreground">
                      {badge}
                    </Badge>
                  </div>
                  <span className="text-xs leading-snug text-muted-foreground">{sub}</span>
                </div>
              </button>
            </div>
          )
        })}
      </div>
      {active === 'direct' ? (
        <div className="flex flex-wrap items-center gap-3.5 rounded-xl border border-border bg-muted p-4">
          <QrVectorView value={binUrl} size={108} />
          <div className="flex min-w-[150px] flex-1 flex-col gap-2">
            <span className="text-xs leading-relaxed text-muted-foreground">
              {isIos
                ? 'Download the build file or copy its link to upload in AppDrop.'
                : 'Scan this QR code on your Android phone to install right away.'}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {isIos ? (
                <ActionBtn
                  className="min-h-11 sm:min-h-8"
                  onClick={() => void openExternalUrl(binUrl)}
                >
                  <Glyph name="download" size={13} />
                  Download build
                </ActionBtn>
              ) : null}
              <ActionBtn
                className="min-h-11 sm:min-h-8"
                aria-label="Copy install link"
                onClick={() => copy(binUrl, 'Install link copied')}
              >
                <Glyph name="copy" size={13} />
                Copy link
              </ActionBtn>
            </div>
          </div>
        </div>
      ) : null}
      <Button
        type="button"
        className={`${BRAND_BTN} mt-1 min-h-11 w-full sm:min-h-11`}
        onClick={runCta}
      >
        {cta}
        <Glyph name="chevron-right" size={14} />
      </Button>
    </ModalShell>
  )
}

export const IosInstallModal = (p: Omit<Parameters<typeof MobileInstallModal>[0], 'kind'>) => (
  <MobileInstallModal {...p} kind="ios" />
)
export const AndroidInstallModal = (p: Omit<Parameters<typeof MobileInstallModal>[0], 'kind'>) => (
  <MobileInstallModal {...p} kind="android" />
)

export function QrShareModal(p: {
  open: boolean
  onOpenChange: (o: boolean) => void
  app: AppItem
}) {
  const { showToast } = useWorkspaceActions()
  const copy = useCopyToast()
  const [target, setTarget] = useState<'web' | 'ios' | 'android'>('web')
  const eff = IS_STORE ? 'web' : target
  const url = useMemo(
    () =>
      eff === 'web'
        ? p.app.deployments.find((d) => d.platform === 'web' && d.url)?.url ||
          `https://${p.app.slug}.disposabl.dev`
        : resolveBinaryArtifactUrl(p.app, eff),
    [p.app, eff],
  )

  const share = async () => {
    hapticSelection()
    const items: Array<{ type: 'text' | 'url'; value: string }> = [
      ...(p.app.name.trim() ? [{ type: 'text' as const, value: p.app.name.trim() }] : []),
      { type: 'url', value: url },
    ]
    try {
      await One.Share.share(items)
    } catch (e) {
      if (typeof e === 'object' && e !== null && 'code' in e && String(e.code) === 'E_SHARE_BUSY')
        return
      try {
        await copyText(url)
        showToast('Link copied', 'success')
      } catch {
        showToast('Could not copy link', 'error')
      }
    }
  }

  return (
    <ModalShell
      open={p.open}
      onOpenChange={p.onOpenChange}
      ariaLabel={`Share ${p.app.name}`}
      title={`Share ${p.app.name}`}
    >
      {!IS_STORE ? (
        <Segmented
          aria-label="Choose link platform"
          value={target}
          options={[
            { value: 'web', label: 'Web' },
            { value: 'ios', label: 'iPhone' },
            { value: 'android', label: 'Android' },
          ]}
          onChange={setTarget}
        />
      ) : null}
      <div className="flex flex-col items-center gap-3.5 py-1.5">
        <QrVectorView value={url} size={168} />
        <span className="max-w-full truncate text-xs text-muted-foreground">{url}</span>
        <div className="flex w-full items-center gap-2">
          <Button
            type="button"
            className={`${BRAND_BTN} min-h-11 flex-1 sm:min-h-10`}
            onClick={() => void share()}
          >
            <Glyph name="share" size={14} />
            Share
          </Button>
          <Button
            type="button"
            variant="secondary"
            className="min-h-11 sm:min-h-10"
            onClick={() => copy(url, 'Link copied')}
          >
            <Glyph name="copy" size={14} />
            Copy
          </Button>
          <IconBtn
            icon="external"
            size={15}
            label="Open link"
            className="h-11 w-11 border border-border sm:h-10 sm:w-10"
            onClick={() => void openExternalUrl(url)}
          />
        </div>
      </div>
    </ModalShell>
  )
}
