import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Separator,
} from '@disposabl/kit/client/ui'
import { cn } from '@disposabl/kit/client/ui/utils'
import {
  formatAppleAgeRating,
  formatAppleVersionState,
  formatEnumLabel,
  formatLocaleLabel,
  formatPlatformLabel,
  formatPlayReleaseStatus,
  formatPlayTrack,
} from '@disposabl/store-clients/formatters'
import {
  APPLE_PREVIEW_SLOT_MAP,
  APPLE_SCREENSHOT_SLOT_MAP,
  PLAY_IMAGE_SLOT_MAP,
  type StoreKind,
} from '@disposabl/store-clients/policies'
import { useAction, useQuery } from 'convex/react'
import { platform } from 'one'
import { MediaViewer } from 'one/ui'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import type { PublishOverview } from '../../../../packages/backend/convex/publish/shared'
import { copyText, hapticSelection, openExternalUrl } from '../../lib/native'
import { formatRelativeTime, type AppItem } from '../../lib/types'
import { appStorePreviewUrl, publishingDocsUrl } from '../../lib/urlSync'
import { AppGlyphTile, DisposablLoader } from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'
import { useIsLiveApp } from '../shared/SettingRow'
import { useWorkspace } from '../shell/WorkspaceContext'
import { Segmented } from '../ui/segmented'
import { NoIndexHead } from './NoIndexHead'
import { PendingBadge } from './PendingBadge'
import { PreviewVideoTile } from './PreviewVideoTile'
import {
  buildStorePreviewModel,
  type PreviewField,
  type PreviewMediaItem,
  type ResolvedStorePreview,
} from './storePreviewModel'

const SLOT_LABELS: Record<string, string> = Object.fromEntries([
  ...Object.entries(APPLE_SCREENSHOT_SLOT_MAP).map(([k, v]) => [k, v.label]),
  ...Object.entries(APPLE_PREVIEW_SLOT_MAP).map(([k, v]) => [k, v.label]),
  ...Object.entries(PLAY_IMAGE_SLOT_MAP).map(([k, v]) => [k, v.label]),
])

const PIPELINE_STEPS = ['submitted', 'reviewing', 'approved', 'rolling_out', 'live'] as const
const PIPELINE_LABELS: Record<(typeof PIPELINE_STEPS)[number], string> = {
  submitted: 'Submitted',
  reviewing: 'Reviewing',
  approved: 'Approved',
  rolling_out: 'Rolling out',
  live: 'Live',
}

function isSafeHttpUrl(raw: string): boolean {
  return /^https?:\/\/[^\s]+$/i.test(raw.trim())
}

function CopyChip({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    },
    [],
  )
  if (!text) return null
  return (
    <button
      type="button"
      aria-label={`Copy ${label}`}
      onClick={() => {
        hapticSelection()
        void copyText(text)
        setCopied(true)
        if (timerRef.current) clearTimeout(timerRef.current)
        timerRef.current = setTimeout(() => setCopied(false), 1600)
      }}
      className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-ds-border bg-transparent px-3 text-xs font-medium text-ds-ink-muted transition-colors duration-[120ms] hover:bg-ds-hover hover:text-ds-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus sm:min-h-8 sm:rounded-md sm:px-2.5 sm:text-[11px]"
    >
      <Glyph name={copied ? 'check' : 'copy'} size={12} />
      <span>{copied ? 'Copied' : 'Copy'}</span>
    </button>
  )
}

function FieldLabelRow({
  label,
  field,
  isLive,
  copyValue,
  counter,
}: {
  label: string
  field?: PreviewField
  isLive: boolean
  copyValue?: string
  counter?: { current: number; max: number }
}) {
  const textToCopy = copyValue ?? field?.value ?? ''
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="text-[13px] font-semibold text-ds-ink">{label}</span>
        {isLive && field?.pending ? (
          <PendingBadge pending={field.pending} label={label} align="start" />
        ) : null}
        {counter ? (
          <span
            className={cn(
              'font-mono text-[11px] tabular-nums',
              counter.current > counter.max ? 'text-destructive' : 'text-ds-ink-muted',
            )}
          >
            {counter.current}/{counter.max}
          </span>
        ) : null}
      </div>
      {textToCopy ? <CopyChip text={textToCopy} label={label} /> : null}
    </div>
  )
}

function InfoRow({
  label,
  field,
  displayValue,
  isLive,
  isUrl,
}: {
  label: string
  field?: PreviewField
  displayValue?: string
  isLive: boolean
  isUrl?: boolean
}) {
  const raw = field?.value ?? ''
  const shown = displayValue ?? (raw || 'Not set')
  const empty = !raw && !displayValue
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ds-border py-2.5 last:border-b-0">
      <div className="flex items-center gap-1.5 text-[13px] text-ds-ink-muted">
        <span>{label}</span>
        {isLive && field?.pending ? (
          <PendingBadge pending={field.pending} label={label} align="start" />
        ) : null}
      </div>
      <div className="flex max-w-[65%] min-w-0 items-center gap-2 text-end">
        {isUrl && raw && isSafeHttpUrl(raw) ? (
          <button
            type="button"
            onClick={() => void openExternalUrl(raw.trim())}
            className="cursor-pointer truncate border-0 bg-transparent p-0 text-end text-[13px] font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
          >
            {raw}
          </button>
        ) : (
          <span
            className={cn(
              'break-words text-[13px] font-medium',
              empty ? 'text-ds-ink-muted' : 'text-ds-ink',
            )}
          >
            {shown}
          </span>
        )}
        {raw ? <CopyChip text={raw} label={label} /> : null}
      </div>
    </div>
  )
}

function MediaCarousel({
  store,
  media,
  isLive,
  appSlug,
}: {
  store: StoreKind
  media: PreviewMediaItem[]
  isLive: boolean
  appSlug: string
}) {
  const slotKeys = useMemo(() => {
    const keys: string[] = []
    for (const m of media) {
      if (!keys.includes(m.slotType)) keys.push(m.slotType)
    }
    return keys
  }, [media])

  const [selectedSlot, setSelectedSlot] = useState<string>(() => slotKeys[0] ?? '')
  const activeSlot = slotKeys.includes(selectedSlot) ? selectedSlot : (slotKeys[0] ?? '')
  const items = useMemo(
    () => (activeSlot ? media.filter((m) => m.slotType === activeSlot) : media),
    [activeSlot, media],
  )

  if (media.length === 0) {
    const exampleSlot = store === 'apple' ? 'APP_IPHONE_67' : 'phoneScreenshots'
    const cmd = `disposabl publish upload-media upload --app ${appSlug} --store ${store} --slot ${exampleSlot} --locale en-US ./screen-1.png`
    return (
      <div className="rounded-xl bg-ds-surface-2 px-4 py-5 text-center">
        <p className="m-0 text-[13px] font-medium text-ds-ink">No screenshots staged yet</p>
        <div className="mt-2.5 overflow-x-auto rounded-lg bg-ds-surface px-3 py-2 text-start">
          <code className="whitespace-pre font-mono text-[11.5px] text-ds-ink-secondary">
            {cmd}
          </code>
        </div>
      </div>
    )
  }

  const pendingItems = isLive ? items.filter((m) => Boolean(m.pending)) : []
  const viewerItems: Array<{ id: string; url: string; alt: string }> = []
  const viewerIndexById = new Map<string, number>()
  for (const m of items) {
    const imgSrc = m.mediaType === 'video' ? m.posterUrl : m.url
    if (imgSrc) {
      viewerIndexById.set(m.id, viewerItems.length)
      viewerItems.push({
        id: m.id,
        url: imgSrc,
        alt: `${SLOT_LABELS[m.slotType] ?? m.slotType} — ${m.fileName}`,
      })
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {slotKeys.length > 1 ? (
        <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto pb-1">
          {slotKeys.map((slot) => {
            const count = media.filter((m) => m.slotType === slot).length
            const hasPending = isLive && media.some((m) => m.slotType === slot && m.pending)
            const active = slot === activeSlot
            return (
              <button
                key={slot}
                type="button"
                onClick={() => {
                  hapticSelection()
                  setSelectedSlot(slot)
                }}
                className={cn(
                  'inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors duration-[120ms] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus sm:min-h-8 sm:px-2.5',
                  active
                    ? 'border-ds-border-strong bg-ds-selected text-ds-ink'
                    : 'border-ds-border bg-transparent text-ds-ink-muted hover:bg-ds-hover hover:text-ds-ink',
                )}
              >
                <span>{SLOT_LABELS[slot] ?? formatEnumLabel(slot)}</span>
                <span className="font-mono text-[11px] tabular-nums text-ds-ink-muted">
                  {count}
                </span>
                {hasPending ? (
                  <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-[light-dark(rgba(245,158,11,0.2),rgba(251,191,36,0.24))] text-[10px] font-bold text-[light-dark(#92400e,#fde68a)]">
                    !
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
      ) : null}

      {pendingItems.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-ds-ink-secondary">
          <span className="font-medium text-ds-ink-muted">Pending media updates:</span>
          {pendingItems.map((m) => (
            <span
              key={m.id}
              className="inline-flex items-center gap-1.5 rounded-lg bg-ds-surface-2 px-2.5 py-1 text-xs text-ds-ink"
            >
              <span className="max-w-[160px] truncate">{m.fileName}</span>
              {m.pending ? (
                <PendingBadge pending={m.pending} label={m.fileName} align="start" />
              ) : null}
            </span>
          ))}
        </div>
      ) : null}

      <MediaViewer items={viewerItems}>
        <div className="flex min-w-0 gap-3 overflow-x-auto pb-2">
          {items.map((m) => {
            const isLandscape =
              m.slotType === 'APP_DESKTOP' ||
              m.slotType === 'APP_APPLE_TV' ||
              m.slotType === 'APP_APPLE_VISION_PRO' ||
              m.slotType === 'tvScreenshots' ||
              m.slotType === 'tvBanner'
            const frameCls = cn(
              'block overflow-hidden rounded-2xl border border-ds-border bg-ds-surface-2 p-0',
              isLandscape ? 'h-[190px] w-[320px]' : 'h-[310px] w-[156px]',
              m.deleted && 'opacity-45',
            )
            const viewerIdx = viewerIndexById.get(m.id)
            const isVideoWithoutPoster = m.mediaType === 'video' && !m.posterUrl
            return (
              <div key={m.id} className="relative shrink-0">
                {isVideoWithoutPoster ? (
                  <PreviewVideoTile url={m.url} fileName={m.fileName} className={frameCls} />
                ) : viewerIdx !== undefined ? (
                  <MediaViewer.Thumbnail
                    index={viewerIdx}
                    className={cn(frameCls, 'cursor-pointer')}
                  >
                    <img
                      src={m.posterUrl ?? m.url}
                      alt={m.fileName}
                      className="block h-full w-full object-cover"
                    />
                  </MediaViewer.Thumbnail>
                ) : null}
                {m.mediaType === 'video' && m.posterUrl ? (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute top-2 start-2 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold text-white"
                  >
                    Video
                  </span>
                ) : null}
                {isLive && m.pending ? (
                  <span
                    aria-hidden="true"
                    title={`Pending ${m.pending.op} for ${m.fileName}`}
                    className="pointer-events-none absolute top-2 end-2 inline-flex h-5 w-5 items-center justify-center rounded-full border border-[light-dark(rgba(180,83,9,0.5),rgba(251,191,36,0.55))] bg-[light-dark(rgba(254,243,199,0.92),rgba(120,53,15,0.9))] text-[11px] font-bold text-[light-dark(#92400e,#fde68a)]"
                  >
                    !
                  </span>
                ) : null}
                {m.deleted ? (
                  <div className="pointer-events-none absolute inset-x-2 bottom-2 rounded-md bg-destructive/90 px-2 py-0.5 text-center text-[10.5px] font-semibold text-white">
                    Pending removal
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      </MediaViewer>
    </div>
  )
}

function UnsubmittedCaution({
  store,
  onOpenSubmitGuide,
}: {
  store: StoreKind
  onOpenSubmitGuide: () => void
}) {
  const storeName = store === 'apple' ? 'App Store' : 'Google Play'
  return (
    <div
      role="status"
      className="flex flex-col gap-3 rounded-xl border border-[light-dark(rgba(180,83,9,0.28),rgba(251,191,36,0.32))] bg-[light-dark(rgba(254,243,199,0.65),rgba(120,53,15,0.24))] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <span
          aria-hidden="true"
          className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[light-dark(#b45309,#f59e0b)] text-[11px] font-bold text-white"
        >
          !
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-semibold text-ds-ink">
            This app needs to be submitted to make it live
          </div>
          <p className="mt-0.5 mb-0 text-xs leading-relaxed text-ds-ink-secondary">
            Previewing your staged {storeName} listing below — none of this data is live on{' '}
            {storeName} yet.
          </p>
        </div>
      </div>
      <Button
        variant="default"
        size="sm"
        onClick={onOpenSubmitGuide}
        className="min-h-11 w-full shrink-0 px-4 sm:min-h-9 sm:w-auto sm:px-3.5"
      >
        Submit to {storeName}
      </Button>
    </div>
  )
}

function SubmissionGuideDialog({
  open,
  onOpenChange,
  store,
  overview,
  model,
  onOpenConnections,
  onConnectNow,
  connecting,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  store: StoreKind
  overview: PublishOverview
  model: ResolvedStorePreview
  onOpenConnections: () => void
  onConnectNow: () => void
  connecting: boolean
}) {
  const isApple = store === 'apple'
  const storeName = isApple ? 'App Store Connect' : 'Google Play Console'
  const consoleUrl = isApple
    ? 'https://appstoreconnect.apple.com/apps'
    : 'https://play.google.com/console'
  const accountReady = isApple ? overview.accountReady.apple : overview.accountReady.play
  const linkInfo = isApple ? overview.appLinks.apple : overview.appLinks.play
  const slug = overview.app.slug

  const cliSnippet = [
    `# 1. Link this app once it exists in ${storeName}`,
    `disposabl publish connect --app ${slug} --store ${store} --identifier ${model.identifier}`,
    '',
    '# 2. Always dry-run before submitting',
    `disposabl publish dry-run --app ${slug} --store ${store}${isApple ? '' : ' --remote-validate'}`,
    '',
    '# 3. Submit validated changes',
    `disposabl publish submit --app ${slug} --store ${store}${isApple ? ' --submit-for-review' : ''}`,
  ].join('\n')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[540px]">
        <DialogHeader>
          <DialogTitle>Submit to {isApple ? 'App Store' : 'Google Play'}</DialogTitle>
          <DialogDescription>
            First-time store records are created once in {storeName}. After that, Disposabl manages
            updates, dry-runs, and review tracking via CLI and MCP.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3 text-[13px] text-ds-ink">
          <div className="rounded-xl bg-ds-surface-2 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">1. Create app record once in {storeName}</span>
              <button
                type="button"
                onClick={() => void openExternalUrl(consoleUrl)}
                className="inline-flex min-h-11 cursor-pointer items-center gap-1 border-0 bg-transparent px-1 text-xs font-medium text-primary hover:underline sm:min-h-8"
              >
                Open console
                <Glyph name="external" size={11} />
              </button>
            </div>
            <p className="mt-1 mb-0 text-xs leading-relaxed text-ds-ink-secondary">
              Register{' '}
              <span className="rounded bg-ds-surface px-1.5 py-0.5 font-mono text-[11px] text-ds-ink">
                {model.identifier}
              </span>{' '}
              in {storeName} and upload your first signed build. Copy any listing field directly
              from this preview page.
            </p>
          </div>

          <div className="rounded-xl bg-ds-surface-2 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">2. Connect developer credentials</span>
              <Badge variant={accountReady ? 'success' : 'warning'}>
                {accountReady ? 'Connected' : 'Missing'}
              </Badge>
            </div>
            <p className="mt-1 mb-2 text-xs leading-relaxed text-ds-ink-secondary">
              {accountReady
                ? `Your account ${isApple ? 'App Store Connect API key' : 'Google Play service account'} is already configured in Disposabl Connections.`
                : `Add your ${isApple ? 'App Store Connect API key' : 'Google Play Service Account JSON'} in Disposabl Connections.`}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {!accountReady ? (
                <Button
                  size="sm"
                  variant="default"
                  onClick={onOpenConnections}
                  className="min-h-11 sm:min-h-8"
                >
                  Open Connections
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="default"
                  disabled={connecting}
                  onClick={onConnectNow}
                  className="min-h-11 sm:min-h-8"
                >
                  {connecting ? 'Connecting…' : `Link ${model.identifier}`}
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={() => void openExternalUrl(publishingDocsUrl())}
                className="min-h-11 sm:min-h-8"
              >
                Read Publishing Docs
              </Button>
            </div>
          </div>

          {linkInfo?.notificationEmail ? (
            <div className="rounded-xl bg-ds-surface-2 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">3. Review status & comments email</span>
                <CopyChip text={linkInfo.notificationEmail} label="notification email" />
              </div>
              <p className="mt-1 mb-1.5 text-xs leading-relaxed text-ds-ink-secondary">
                {isApple
                  ? 'Apple webhooks track state changes automatically. Forward Resolution Center emails here to capture reviewer comments.'
                  : 'Google Play has no review-status webhook. Add this address in Play Console notifications to capture review status and policy feedback automatically.'}
              </p>
              <code className="block break-all rounded-lg bg-ds-surface px-2.5 py-1.5 font-mono text-[11.5px] text-ds-ink">
                {linkInfo.notificationEmail}
              </code>
            </div>
          ) : null}

          <div className="rounded-xl bg-ds-surface-2 p-3.5">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="font-semibold">CLI workflow</span>
              <CopyChip text={cliSnippet} label="CLI workflow" />
            </div>
            <pre className="m-0 overflow-x-auto rounded-lg bg-ds-surface p-2.5 font-mono text-[11.5px] leading-relaxed text-ds-ink">
              {cliSnippet}
            </pre>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function SubmissionsAndLogSection({
  store,
  overview,
  onCheckSubmission,
  checkingId,
}: {
  store: StoreKind
  overview: PublishOverview
  onCheckSubmission: (id: Id<'publishSubmissions'>) => void
  checkingId: string | null
}) {
  const [filter, setFilter] = useState<'all' | 'status' | 'comment' | 'edit'>('all')
  const submissions = useMemo(
    () => overview.submissions.filter((s) => s.store === store),
    [overview.submissions, store],
  )
  const events = useMemo(() => {
    const storeEvents = overview.events.filter((e) => e.store === store)
    if (filter === 'all') return storeEvents
    if (filter === 'comment')
      return storeEvents.filter((e) => e.kind === 'comment' || e.kind === 'email')
    if (filter === 'edit')
      return storeEvents.filter((e) => e.kind === 'edit' || e.kind === 'dry_run')
    return storeEvents.filter((e) => e.kind === 'status' || e.kind === 'error')
  }, [filter, overview.events, store])

  return (
    <section
      aria-label="Submissions and review status log"
      className="flex flex-col gap-5 rounded-2xl border border-ds-border bg-ds-surface p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="m-0 text-[15px] font-semibold text-ds-ink">Submissions & Review Log</h3>
          <p className="mt-0.5 mb-0 text-xs text-ds-ink-muted">
            Tracks all store submissions, webhooks, Resend review emails, and comments.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', 'status', 'comment', 'edit'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setFilter(k)}
              className={cn(
                'min-h-11 cursor-pointer rounded-lg border px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus sm:min-h-8 sm:rounded-md sm:px-2.5 sm:text-[11.5px]',
                filter === k
                  ? 'border-ds-border-strong bg-ds-selected text-ds-ink'
                  : 'border-ds-border bg-transparent text-ds-ink-muted hover:bg-ds-hover',
              )}
            >
              {k === 'all'
                ? 'All'
                : k === 'comment'
                  ? 'Comments & Emails'
                  : k === 'edit'
                    ? 'Edits & Dry Runs'
                    : 'Status'}
            </button>
          ))}
        </div>
      </div>

      {submissions.length > 0 ? (
        <div className="flex flex-col gap-3">
          {submissions.map((sub) => {
            const kind = sub.state.kind
            const rejected = kind === 'rejected'
            const stepIdx = rejected
              ? 1
              : PIPELINE_STEPS.indexOf(kind as (typeof PIPELINE_STEPS)[number])
            return (
              <div key={sub._id} className="flex flex-col gap-2.5 rounded-xl bg-ds-surface-2 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="truncate text-[13.5px] font-semibold text-ds-ink">
                      {sub.label}
                    </span>
                    <Badge variant="secondary">{formatEnumLabel(sub.subjectType)}</Badge>
                    <Badge
                      variant={
                        kind === 'live'
                          ? 'success'
                          : rejected
                            ? 'destructive'
                            : kind === 'approved' || kind === 'rolling_out'
                              ? 'info'
                              : 'warning'
                      }
                    >
                      {kind === 'rolling_out' &&
                      sub.state.kind === 'rolling_out' &&
                      sub.state.rolloutPercent !== undefined
                        ? `Rolling out (${sub.state.rolloutPercent}%)`
                        : formatEnumLabel(kind)}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] tabular-nums text-ds-ink-muted">
                      {formatRelativeTime(sub.updatedAt)}
                    </span>
                    {kind !== 'live' && kind !== 'rejected' ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={checkingId === sub._id}
                        onClick={() => onCheckSubmission(sub._id)}
                        className="min-h-11 px-3 text-xs sm:min-h-8 sm:px-2.5 sm:text-[11.5px]"
                      >
                        {checkingId === sub._id ? 'Checking…' : 'Check status'}
                      </Button>
                    ) : null}
                  </div>
                </div>

                {/* Progress stepper */}
                <div className="grid grid-cols-5 gap-1.5">
                  {PIPELINE_STEPS.map((step, idx) => {
                    const reached = idx <= stepIdx
                    const isRejectStop = rejected && idx === 1
                    return (
                      <div key={step} className="flex flex-col gap-1">
                        <div
                          className={cn(
                            'h-1.5 rounded-full',
                            isRejectStop
                              ? 'bg-destructive'
                              : reached
                                ? 'bg-primary'
                                : 'bg-ds-border',
                          )}
                        />
                        <span
                          className={cn(
                            'truncate text-[10.5px]',
                            isRejectStop
                              ? 'font-medium text-destructive'
                              : reached
                                ? 'font-medium text-ds-ink'
                                : 'text-ds-ink-muted',
                          )}
                        >
                          {isRejectStop ? 'Rejected' : PIPELINE_LABELS[step]}
                        </span>
                      </div>
                    )
                  })}
                </div>

                {sub.state.kind === 'rejected' && sub.state.reason ? (
                  <p className="m-0 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
                    {sub.state.reason}
                  </p>
                ) : null}
              </div>
            )
          })}
        </div>
      ) : (
        <div className="rounded-xl bg-ds-surface-2 px-4 py-3 text-xs text-ds-ink-muted">
          No submissions tracked for {store === 'apple' ? 'App Store' : 'Google Play'} yet.
        </div>
      )}

      <Separator />

      {events.length > 0 ? (
        <div className="flex flex-col divide-y divide-ds-border">
          {events.slice(0, 40).map((ev) => (
            <div key={ev._id} className="flex flex-col gap-1 py-2.5 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <Badge
                    variant={
                      ev.kind === 'error'
                        ? 'destructive'
                        : ev.kind === 'comment' || ev.kind === 'email'
                          ? 'info'
                          : ev.status === 'live' || ev.status === 'passed'
                            ? 'success'
                            : 'secondary'
                    }
                  >
                    {ev.kind === 'email' ? 'Review email' : formatEnumLabel(ev.kind)}
                  </Badge>
                  <span className="truncate text-[13px] font-medium text-ds-ink">{ev.title}</span>
                </div>
                <div className="flex shrink-0 items-center gap-2 text-[11px] text-ds-ink-muted">
                  <span className="font-mono">{ev.source}</span>
                  <span className="tabular-nums">{formatRelativeTime(ev.createdAt)}</span>
                </div>
              </div>
              {ev.body ? (
                <p className="m-0 rounded-lg bg-ds-surface-2 px-2.5 py-2 text-xs leading-relaxed whitespace-pre-wrap break-words text-ds-ink-secondary">
                  {ev.body}
                </p>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <p className="m-0 text-xs text-ds-ink-muted">No status events matching this filter yet.</p>
      )}
    </section>
  )
}

function AppleStorefront({
  app,
  overview,
  model,
  onOpenSubmitGuide,
}: {
  app: AppItem
  overview: PublishOverview
  model: ResolvedStorePreview
  onOpenSubmitGuide: () => void
}) {
  const versionMeta = formatAppleVersionState(model.editableVersionState)
  const keywords = (model.keywords?.value ?? '')
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean)

  return (
    <div className="flex flex-col gap-6">
      {/* App Store Product Hero */}
      <section className="flex flex-col gap-4 rounded-2xl border border-ds-border bg-ds-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-start gap-4 sm:gap-5">
          <div className="shrink-0 overflow-hidden rounded-[22px] border border-ds-border shadow-ds-sm">
            <AppGlyphTile
              name={model.name.value || app.name}
              slug={app.slug}
              iconUrl={model.iconUrl}
              size={96}
            />
          </div>
          <div className="flex min-w-[200px] flex-1 flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="m-0 text-[24px] leading-tight font-bold tracking-[-0.02em] text-ds-ink">
                {model.name.value || app.name}
              </h1>
              {model.isLive && model.name.pending ? (
                <PendingBadge pending={model.name.pending} label="App Name" align="start" />
              ) : null}
              <CopyChip text={model.name.value || app.name} label="App Name" />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <p
                className={cn(
                  'm-0 text-[15px]',
                  model.subtitleOrShort.value ? 'text-ds-ink-secondary' : 'text-ds-ink-muted',
                )}
              >
                {model.subtitleOrShort.value || 'No subtitle staged yet'}
              </p>
              {model.isLive && model.subtitleOrShort.pending ? (
                <PendingBadge
                  pending={model.subtitleOrShort.pending}
                  label="Subtitle"
                  align="start"
                />
              ) : null}
              {model.subtitleOrShort.value ? (
                <CopyChip text={model.subtitleOrShort.value} label="Subtitle" />
              ) : null}
            </div>

            <div className="mt-1 flex flex-wrap items-center gap-2">
              <span className="inline-flex h-8 items-center rounded-full bg-primary px-4 text-xs font-semibold text-primary-foreground">
                {model.isLive ? 'Live on App Store' : 'Preview'}
              </span>
              <span className="font-mono text-xs text-ds-ink-muted">{model.identifier}</span>
              {model.editableVersionState ? (
                <Badge
                  variant={
                    versionMeta.tone === 'live'
                      ? 'success'
                      : versionMeta.tone === 'rejected'
                        ? 'destructive'
                        : 'secondary'
                  }
                >
                  {versionMeta.label}
                </Badge>
              ) : null}
            </div>
          </div>
        </div>

        {/* Unsubmitted caution right below hero name */}
        {!model.isLive ? (
          <UnsubmittedCaution store="apple" onOpenSubmitGuide={onOpenSubmitGuide} />
        ) : null}

        {/* App Store Metadata Strip */}
        <div className="grid grid-cols-2 gap-3 border-t border-ds-border pt-4 sm:grid-cols-4">
          <div className="flex flex-col gap-0.5">
            <span className="text-[11px] font-medium text-ds-ink-muted">Age Rating</span>
            <span className="text-[16px] font-semibold tabular-nums text-ds-ink">
              {formatAppleAgeRating(model.ageRating)}
            </span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[11px] font-medium text-ds-ink-muted">Category</span>
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[14px] font-semibold text-ds-ink">
                {model.primaryCategory?.value
                  ? formatEnumLabel(model.primaryCategory.value)
                  : 'Not set'}
              </span>
              {model.isLive && model.primaryCategory?.pending ? (
                <PendingBadge
                  pending={model.primaryCategory.pending}
                  label="Primary Category"
                  align="start"
                />
              ) : null}
            </div>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[11px] font-medium text-ds-ink-muted">Version</span>
            <span className="text-[14px] font-semibold tabular-nums text-ds-ink">
              {model.liveVersion ?? model.editableVersion ?? '1.0'}
            </span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[11px] font-medium text-ds-ink-muted">Platforms</span>
            <span className="truncate text-[14px] font-semibold text-ds-ink">
              {model.platforms.map(formatPlatformLabel).join(', ')}
            </span>
          </div>
        </div>
      </section>

      {/* Screenshots & Previews */}
      <section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-ds-border bg-ds-surface p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="m-0 text-[16px] font-semibold text-ds-ink">Preview & Screenshots</h2>
          <span className="font-mono text-xs tabular-nums text-ds-ink-muted">
            {model.media.length} asset{model.media.length === 1 ? '' : 's'}
          </span>
        </div>
        <MediaCarousel
          store="apple"
          media={model.media}
          isLive={model.isLive}
          appSlug={overview.app.slug}
        />
      </section>

      {/* Promotional Text + Description + Keywords */}
      <section className="flex flex-col gap-5 rounded-2xl border border-ds-border bg-ds-surface p-5">
        {model.promotionalText?.value || model.promotionalText?.pending ? (
          <div className="flex flex-col gap-1.5 rounded-xl bg-ds-surface-2 p-3.5">
            <FieldLabelRow
              label="Promotional Text"
              field={model.promotionalText}
              isLive={model.isLive}
              counter={{ current: model.promotionalText.value.length, max: 170 }}
            />
            <p className="m-0 text-[13.5px] leading-relaxed text-ds-ink">
              {model.promotionalText.value}
            </p>
          </div>
        ) : null}

        <div className="flex flex-col gap-2">
          <FieldLabelRow
            label="Description"
            field={model.description}
            isLive={model.isLive}
            counter={{ current: model.description.value.length, max: 4000 }}
          />
          <p
            className={cn(
              'm-0 text-[14px] leading-[1.65] whitespace-pre-wrap break-words',
              model.description.value ? 'text-ds-ink' : 'text-ds-ink-muted',
            )}
          >
            {model.description.value || 'No App Store description staged yet.'}
          </p>
        </div>

        <Separator />

        <div className="flex flex-col gap-2">
          <FieldLabelRow
            label="Keywords"
            field={model.keywords}
            isLive={model.isLive}
            counter={{ current: (model.keywords?.value ?? '').length, max: 100 }}
          />
          {keywords.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {keywords.map((kw) => (
                <span
                  key={kw}
                  className="rounded-lg border border-ds-border bg-ds-surface-2 px-2.5 py-1 text-xs font-medium text-ds-ink"
                >
                  {kw}
                </span>
              ))}
            </div>
          ) : (
            <span className="text-xs text-ds-ink-muted">No keywords staged yet.</span>
          )}
        </div>
      </section>

      {/* What's New */}
      <section className="flex flex-col gap-2 rounded-2xl border border-ds-border bg-ds-surface p-5">
        <FieldLabelRow
          label={`What's New${model.editableVersion || model.liveVersion ? ` · Version ${model.editableVersion ?? model.liveVersion}` : ''}`}
          field={model.whatsNew}
          isLive={model.isLive}
          counter={{ current: model.whatsNew.value.length, max: 4000 }}
        />
        <p
          className={cn(
            'm-0 text-[13.5px] leading-relaxed whitespace-pre-wrap break-words',
            model.whatsNew.value ? 'text-ds-ink' : 'text-ds-ink-muted',
          )}
        >
          {model.whatsNew.value || 'No release notes staged yet.'}
        </p>
      </section>

      {/* Information Table */}
      <section className="flex flex-col gap-1 rounded-2xl border border-ds-border bg-ds-surface p-5">
        <h2 className="m-0 mb-2 text-[16px] font-semibold text-ds-ink">Information</h2>
        <InfoRow label="Bundle ID" displayValue={model.identifier} isLive={model.isLive} />
        <InfoRow
          label="Primary Category"
          field={model.primaryCategory}
          displayValue={
            model.primaryCategory?.value ? formatEnumLabel(model.primaryCategory.value) : undefined
          }
          isLive={model.isLive}
        />
        <InfoRow
          label="Secondary Category"
          field={model.secondaryCategory}
          displayValue={
            model.secondaryCategory?.value
              ? formatEnumLabel(model.secondaryCategory.value)
              : undefined
          }
          isLive={model.isLive}
        />
        <InfoRow label="Copyright" field={model.copyright} isLive={model.isLive} />
        <InfoRow
          label="Release Type"
          field={model.releaseType}
          displayValue={
            model.releaseType?.value ? formatEnumLabel(model.releaseType.value) : undefined
          }
          isLive={model.isLive}
        />
        <InfoRow
          label="Phased Release"
          field={model.phasedRelease}
          displayValue={
            model.phasedRelease?.value ? formatEnumLabel(model.phasedRelease.value) : undefined
          }
          isLive={model.isLive}
        />
        <InfoRow label="Support URL" field={model.supportUrl} isLive={model.isLive} isUrl />
        <InfoRow label="Marketing URL" field={model.marketingUrl} isLive={model.isLive} isUrl />
        <InfoRow
          label="Privacy Policy URL"
          field={model.privacyPolicyUrl}
          isLive={model.isLive}
          isUrl
        />
        <InfoRow
          label="Privacy Choices URL"
          field={model.privacyChoicesUrl}
          isLive={model.isLive}
          isUrl
        />
        <InfoRow
          label="Accessibility URL"
          field={model.accessibilityUrl}
          isLive={model.isLive}
          isUrl
        />
        <InfoRow
          label="Content Rights"
          field={model.contentRights}
          displayValue={
            model.contentRights?.value ? formatEnumLabel(model.contentRights.value) : undefined
          }
          isLive={model.isLive}
        />
      </section>

      {/* Collapsible App Review, Builds & Monetization */}
      <Collapsible className="rounded-2xl border border-ds-border bg-ds-surface p-5">
        <CollapsibleTrigger className="flex w-full cursor-pointer items-center justify-between border-0 bg-transparent p-0 text-start text-[15px] font-semibold text-ds-ink">
          <span>App Review, Builds & Monetization</span>
          <Glyph name="chevron-right" size={14} color="var(--ds-ink-muted)" />
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-4 flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <FieldLabelRow
              label="App Review Notes"
              field={model.reviewNotes}
              isLive={model.isLive}
            />
            <p className="m-0 text-xs leading-relaxed whitespace-pre-wrap text-ds-ink-secondary">
              {model.reviewNotes?.value || 'No App Review notes set.'}
            </p>
            {model.reviewContact ? (
              <span className="text-xs text-ds-ink-muted">
                Reviewer contact: {model.reviewContact}
              </span>
            ) : null}
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-xl bg-ds-surface-2 p-3">
              <div className="text-[11px] text-ds-ink-muted">Builds</div>
              <div className="text-lg font-semibold tabular-nums text-ds-ink">
                {model.builds.length}
              </div>
            </div>
            <div className="rounded-xl bg-ds-surface-2 p-3">
              <div className="text-[11px] text-ds-ink-muted">IAPs / Subs</div>
              <div className="text-lg font-semibold tabular-nums text-ds-ink">
                {model.monetization.inAppPurchases} / {model.monetization.subscriptions}
              </div>
            </div>
            <div className="rounded-xl bg-ds-surface-2 p-3">
              <div className="text-[11px] text-ds-ink-muted">In-App Events</div>
              <div className="text-lg font-semibold tabular-nums text-ds-ink">
                {model.monetization.appEvents}
              </div>
            </div>
            <div className="rounded-xl bg-ds-surface-2 p-3">
              <div className="text-[11px] text-ds-ink-muted">Custom Pages</div>
              <div className="text-lg font-semibold tabular-nums text-ds-ink">
                {model.monetization.customProductPages}
              </div>
            </div>
          </div>

          {model.recentReviews.length > 0 ? (
            <div className="flex flex-col gap-2">
              <span className="text-xs font-semibold text-ds-ink">Recent Customer Reviews</span>
              {model.recentReviews.slice(0, 5).map((r) => (
                <div key={r.id} className="rounded-xl bg-ds-surface-2 p-3 text-xs">
                  <div className="flex items-center justify-between gap-2 font-semibold text-ds-ink">
                    <span>{r.title || r.author || 'Customer'}</span>
                    {r.rating ? <span className="tabular-nums">{r.rating} / 5</span> : null}
                  </div>
                  {r.body ? <p className="mt-1 mb-0 text-ds-ink-secondary">{r.body}</p> : null}
                </div>
              ))}
            </div>
          ) : null}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

function PlayStorefront({
  app,
  overview,
  model,
  onOpenSubmitGuide,
}: {
  app: AppItem
  overview: PublishOverview
  model: ResolvedStorePreview
  onOpenSubmitGuide: () => void
}) {
  return (
    <div className="flex flex-col gap-6">
      {/* Google Play Hero */}
      <section className="flex flex-col gap-4 rounded-2xl border border-ds-border bg-ds-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-start gap-4 sm:gap-5">
          <div className="relative shrink-0">
            <div
              className={cn(
                'overflow-hidden rounded-[20px] border border-ds-border shadow-ds-sm',
                model.iconDeleted && 'opacity-45',
              )}
            >
              <AppGlyphTile
                name={model.name.value || app.name}
                slug={app.slug}
                iconUrl={model.iconUrl}
                size={88}
              />
            </div>
            {model.isLive && model.iconPending ? (
              <div className="absolute -top-1.5 -end-1.5">
                <PendingBadge pending={model.iconPending} label="App Icon" align="start" />
              </div>
            ) : null}
          </div>
          <div className="flex min-w-[200px] flex-1 flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="m-0 text-[24px] leading-tight font-bold tracking-[-0.02em] text-ds-ink">
                {model.name.value || app.name}
              </h1>
              {model.isLive && model.name.pending ? (
                <PendingBadge pending={model.name.pending} label="App Name" align="start" />
              ) : null}
              <CopyChip text={model.name.value || app.name} label="App Name" />
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-ds-ink-muted">
              <span className="font-mono">{model.identifier}</span>
              {overview.appLinks.play?.managedPublishingDetected ? (
                <Badge variant="info">Managed Publishing</Badge>
              ) : null}
            </div>

            <div className="mt-1 flex flex-wrap items-center gap-2">
              <span className="inline-flex h-8 items-center rounded-lg bg-[light-dark(#01875f,#34d399)] px-4 text-xs font-semibold text-[light-dark(#ffffff,#052e16)]">
                {model.isLive ? 'Live on Google Play' : 'Preview'}
              </span>
              {model.defaultLanguage?.value ? (
                <span className="text-xs text-ds-ink-muted">
                  Default: {formatLocaleLabel(model.defaultLanguage.value)}
                </span>
              ) : null}
            </div>
          </div>
        </div>

        {/* Unsubmitted caution right below hero name */}
        {!model.isLive ? (
          <UnsubmittedCaution store="play" onOpenSubmitGuide={onOpenSubmitGuide} />
        ) : null}

        {/* Feature Graphic — keep overflow-hidden on inner media box so PendingBadge popover never clips */}
        {model.featureGraphic ? (
          <div className="relative">
            <div
              className={cn(
                'overflow-hidden rounded-xl bg-ds-surface-2',
                model.featureGraphic.deleted && 'opacity-45',
              )}
            >
              <img
                src={model.featureGraphic.url}
                alt="Google Play Feature Graphic"
                className="block aspect-[1024/500] w-full object-cover"
              />
            </div>
            {model.isLive && model.featureGraphic.pending ? (
              <div className="absolute top-2.5 end-2.5">
                <PendingBadge pending={model.featureGraphic.pending} label="Feature Graphic" />
              </div>
            ) : null}
            {model.featureGraphic.deleted ? (
              <div className="pointer-events-none absolute inset-x-3 bottom-3 rounded-md bg-destructive/90 px-2.5 py-1 text-center text-xs font-semibold text-white">
                Pending removal
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Screenshots */}
      <section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-ds-border bg-ds-surface p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="m-0 text-[16px] font-semibold text-ds-ink">Screenshots</h2>
          <span className="font-mono text-xs tabular-nums text-ds-ink-muted">
            {model.media.length} asset{model.media.length === 1 ? '' : 's'}
          </span>
        </div>
        <MediaCarousel
          store="play"
          media={model.media}
          isLive={model.isLive}
          appSlug={overview.app.slug}
        />
      </section>

      {/* About this app (Short + Full Description + Promo Video) */}
      <section className="flex flex-col gap-4 rounded-2xl border border-ds-border bg-ds-surface p-5">
        <h2 className="m-0 text-[16px] font-semibold text-ds-ink">About this app</h2>

        <div className="flex flex-col gap-1.5 rounded-xl bg-ds-surface-2 p-3.5">
          <FieldLabelRow
            label="Short description"
            field={model.subtitleOrShort}
            isLive={model.isLive}
            counter={{ current: model.subtitleOrShort.value.length, max: 80 }}
          />
          <p
            className={cn(
              'm-0 text-[14px] leading-relaxed font-medium',
              model.subtitleOrShort.value ? 'text-ds-ink' : 'text-ds-ink-muted',
            )}
          >
            {model.subtitleOrShort.value || 'No short description staged yet.'}
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <FieldLabelRow
            label="Full description"
            field={model.description}
            isLive={model.isLive}
            counter={{ current: model.description.value.length, max: 4000 }}
          />
          <p
            className={cn(
              'm-0 text-[14px] leading-[1.65] whitespace-pre-wrap break-words',
              model.description.value ? 'text-ds-ink' : 'text-ds-ink-muted',
            )}
          >
            {model.description.value || 'No Play Store full description staged yet.'}
          </p>
        </div>

        {model.videoUrl?.value || model.videoUrl?.pending ? (
          <InfoRow
            label="Promo Video (YouTube)"
            field={model.videoUrl}
            isLive={model.isLive}
            isUrl
          />
        ) : null}
      </section>

      {/* What's New & Release Tracks */}
      <section className="flex flex-col gap-4 rounded-2xl border border-ds-border bg-ds-surface p-5">
        <FieldLabelRow
          label="What's new"
          field={model.whatsNew}
          isLive={model.isLive}
          counter={{ current: model.whatsNew.value.length, max: 500 }}
        />
        <p
          className={cn(
            'm-0 text-[13.5px] leading-relaxed whitespace-pre-wrap break-words',
            model.whatsNew.value ? 'text-ds-ink' : 'text-ds-ink-muted',
          )}
        >
          {model.whatsNew.value || 'No release notes staged yet.'}
        </p>

        {model.tracks.length > 0 ? (
          <>
            <Separator />
            <div className="flex flex-col gap-2">
              <span className="text-xs font-semibold text-ds-ink">Release Tracks</span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {model.tracks.map((t) => {
                  const st = formatPlayReleaseStatus(t.status)
                  return (
                    <div
                      key={t.track}
                      className="flex items-center justify-between gap-2 rounded-xl bg-ds-surface-2 px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-ds-ink">
                          {formatPlayTrack(t.track)}
                        </div>
                        <div className="truncate font-mono text-[11px] text-ds-ink-muted">
                          {t.versionCodes.length > 0 ? `v${t.versionCodes.join(', ')}` : 'No build'}
                          {t.userFraction !== undefined
                            ? ` · ${Math.round(t.userFraction * 100)}%`
                            : ''}
                        </div>
                      </div>
                      <Badge
                        variant={
                          st.tone === 'live'
                            ? 'success'
                            : st.tone === 'rejected'
                              ? 'destructive'
                              : 'secondary'
                        }
                      >
                        {st.label}
                      </Badge>
                    </div>
                  )
                })}
              </div>
            </div>
          </>
        ) : null}
      </section>

      {/* App Support / Developer Contact */}
      <section className="flex flex-col gap-1 rounded-2xl border border-ds-border bg-ds-surface p-5">
        <h2 className="m-0 mb-2 text-[16px] font-semibold text-ds-ink">App support</h2>
        <InfoRow label="Package Name" displayValue={model.identifier} isLive={model.isLive} />
        <InfoRow label="Contact Email" field={model.contactEmail} isLive={model.isLive} />
        <InfoRow
          label="Developer Website"
          field={model.contactWebsite}
          isLive={model.isLive}
          isUrl
        />
        <InfoRow label="Contact Phone" field={model.contactPhone} isLive={model.isLive} />
        <InfoRow
          label="Default Language"
          field={model.defaultLanguage}
          displayValue={
            model.defaultLanguage?.value
              ? formatLocaleLabel(model.defaultLanguage.value)
              : undefined
          }
          isLive={model.isLive}
        />
      </section>

      {/* Collapsible Bundles, Monetization & Play Reviews */}
      {model.builds.length > 0 ||
      model.recentReviews.length > 0 ||
      model.monetization.subscriptions > 0 ? (
        <Collapsible className="rounded-2xl border border-ds-border bg-ds-surface p-5">
          <CollapsibleTrigger className="flex w-full cursor-pointer items-center justify-between border-0 bg-transparent p-0 text-start text-[15px] font-semibold text-ds-ink">
            <span>Bundles, Monetization & Reviews</span>
            <Glyph name="chevron-right" size={14} color="var(--ds-ink-muted)" />
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-4 flex flex-col gap-3">
            <div className="grid grid-cols-3 gap-2.5">
              <div className="rounded-xl bg-ds-surface-2 p-3">
                <div className="text-[11px] text-ds-ink-muted">AAB Bundles</div>
                <div className="text-lg font-semibold tabular-nums text-ds-ink">
                  {model.builds.length}
                </div>
              </div>
              <div className="rounded-xl bg-ds-surface-2 p-3">
                <div className="text-[11px] text-ds-ink-muted">Subscriptions</div>
                <div className="text-lg font-semibold tabular-nums text-ds-ink">
                  {model.monetization.subscriptions}
                </div>
              </div>
              <div className="rounded-xl bg-ds-surface-2 p-3">
                <div className="text-[11px] text-ds-ink-muted">Products</div>
                <div className="text-lg font-semibold tabular-nums text-ds-ink">
                  {model.monetization.inAppPurchases}
                </div>
              </div>
            </div>
            {model.recentReviews.slice(0, 5).map((r) => (
              <div key={r.id} className="rounded-xl bg-ds-surface-2 p-3 text-xs">
                <div className="flex items-center justify-between gap-2 font-semibold text-ds-ink">
                  <span>{r.author || 'Play user'}</span>
                  {r.rating ? <span className="tabular-nums">{r.rating} / 5</span> : null}
                </div>
                {r.body ? <p className="mt-1 mb-0 text-ds-ink-secondary">{r.body}</p> : null}
                {r.reply ? (
                  <p className="mt-1.5 mb-0 rounded bg-ds-surface px-2 py-1 text-ds-ink-muted">
                    Reply: {r.reply}
                  </p>
                ) : null}
              </div>
            ))}
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  )
}

function buildDemoPublishOverview(app: AppItem): PublishOverview {
  const now = Date.now()
  const bundleId = `dev.disposabl.${app.slug.replace(/[^a-z0-9]/gi, '')}`
  const liveAppleSnap = JSON.stringify({
    fetchedAt: now - 15 * 60_000,
    apiVersion: '4.6.1',
    app: {
      id: '6740192831',
      name: app.name,
      bundleId,
      sku: app.slug.toUpperCase(),
      primaryLocale: 'en-US',
      contentRightsDeclaration: 'DOES_NOT_USE_THIRD_PARTY_CONTENT',
    },
    appInfos: [
      {
        id: 'ai_demo',
        appStoreAgeRating: 'FOUR_PLUS',
        primaryCategoryId: 'ENTERTAINMENT',
        secondaryCategoryId: 'UTILITIES',
        localizations: [
          {
            id: 'ail_demo',
            locale: 'en-US',
            name: app.name,
            subtitle: 'Interactive winter diorama',
            privacyPolicyUrl: `https://${app.slug}.disposabl.xyz/privacy`,
          },
        ],
      },
    ],
    versions: [
      {
        id: 'ver_demo_1',
        platform: 'IOS',
        versionString: '1.2.0',
        state: 'READY_FOR_DISTRIBUTION',
        copyright: `© ${new Date().getFullYear()} ${app.name}`,
        releaseType: 'AFTER_APPROVAL',
        isEditable: false,
        isLive: true,
        localizations: [
          {
            id: 'vl_demo_1',
            locale: 'en-US',
            promotionalText: 'Shake to trigger snowfall and customize winter scenes.',
            description: `${app.name} turns your device into a calm, tactile interactive scene with smooth physics, adaptive light and dark themes, and instant offline performance.`,
            keywords: '3d,snow,calm,interactive,scene,winter',
            whatsNew: 'Added crisp 60fps weather lighting and reduced battery usage.',
            supportUrl: `https://${app.slug}.disposabl.xyz/support`,
            marketingUrl: `https://${app.slug}.disposabl.xyz`,
          },
        ],
        reviewDetail: {
          id: 'rd_demo',
          contactFirstName: 'Disposabl',
          contactLastName: 'Team',
          contactEmail: 'support@disposabl.dev',
          notes: 'No sign-in required to test the primary experience.',
        },
      },
    ],
    media: [],
    builds: [
      { id: 'b1', version: '42', appVersion: '1.2.0', platform: 'IOS', processingState: 'VALID' },
    ],
    reviewSubmissions: [],
    monetizationSummary: {
      inAppPurchaseCount: 1,
      subscriptionGroupCount: 0,
      retentionMessageCount: 0,
      appEventCount: 1,
      customProductPageCount: 0,
      availableTerritoryCount: 175,
    },
    recentCustomerReviews: [],
  })

  return {
    app: {
      _id: app._id as Id<'apps'>,
      name: app.name,
      slug: app.slug,
      iconUrl: app.iconUrl ?? null,
      platforms: app.platforms,
      siteUrl: app.url ?? `https://${app.slug}.disposabl.xyz`,
    },
    previewUrls: {
      appStore: appStorePreviewUrl(app._id, 'apple'),
      playStore: appStorePreviewUrl(app._id, 'play'),
    },
    accountReady: { apple: true, play: false },
    appLinks: {
      apple: {
        bundleId,
        externalId: '6740192831',
        webhookActive: true,
        notificationEmail: 'publish+demoapple1234@mail.disposabl.dev',
      },
      play: {
        packageName: bundleId,
        notificationEmail: 'publish+demoplay5678@mail.disposabl.dev',
      },
    },
    stores: {
      apple: {
        _id: 'ps_demo_apple' as Id<'publishStores'>,
        store: 'apple',
        state: {
          kind: 'connected',
          identifier: bundleId,
          externalId: '6740192831',
          snapshotJson: liveAppleSnap,
          syncedAt: now - 15 * 60_000,
        },
        updatedAt: now - 15 * 60_000,
      },
      play: {
        _id: 'ps_demo_play' as Id<'publishStores'>,
        store: 'play',
        state: { kind: 'unlinked', identifier: bundleId },
        updatedAt: now - 10 * 60_000,
      },
    },
    drafts: {
      apple: {
        _id: 'pd_demo_apple' as Id<'publishDrafts'>,
        store: 'apple',
        changes: [
          {
            resource: 'versionLocalization',
            field: 'versionLocalization.promotionalText',
            locale: 'en-US',
            platform: 'IOS',
            op: 'set',
            before: 'Shake to trigger snowfall and customize winter scenes.',
            after: 'Shake for fresh snowfall, customize lighting, and capture snapshots in 60fps.',
          },
          {
            resource: 'appInfoLocalization',
            field: 'appInfoLocalization.subtitle',
            locale: 'en-US',
            platform: 'IOS',
            op: 'set',
            before: 'Interactive winter diorama',
            after: 'Tactile 3D winter scenes',
          },
        ],
        state: {
          kind: 'draft',
          revision: 3,
          dryRun: {
            revision: 3,
            ok: true,
            checkedAt: now - 2 * 60_000,
            remoteValidated: false,
            rateLimitOk: true,
            cooldownRemainingMs: 0,
            issues: [],
          },
        },
        updatedAt: now - 2 * 60_000,
      },
      play: {
        _id: 'pd_demo_play' as Id<'publishDrafts'>,
        store: 'play',
        changes: [
          {
            resource: 'listing',
            field: 'listing.title',
            locale: 'en-US',
            platform: 'ANDROID',
            op: 'set',
            after: app.name,
          },
          {
            resource: 'listing',
            field: 'listing.shortDescription',
            locale: 'en-US',
            platform: 'ANDROID',
            op: 'set',
            after: 'Tactile 3D winter scenes with smooth physics and offline support.',
          },
          {
            resource: 'listing',
            field: 'listing.fullDescription',
            locale: 'en-US',
            platform: 'ANDROID',
            op: 'set',
            after: `${app.name} brings calm, interactive 3D scenes to your Android device with adaptive Material theming, fluid physics, and instant offline launch.`,
          },
          {
            resource: 'track',
            field: 'track.releaseNotes',
            locale: 'en-US',
            platform: 'ANDROID',
            track: 'production',
            op: 'set',
            after:
              'Initial Android release with smooth 60fps snow physics and Material theme sync.',
          },
          {
            resource: 'details',
            field: 'details.contactEmail',
            platform: 'ANDROID',
            op: 'set',
            after: 'support@disposabl.dev',
          },
        ],
        state: { kind: 'draft', revision: 1 },
        updatedAt: now - 5 * 60_000,
      },
    },
    submissions: [
      {
        _id: 'sub_demo_apple' as Id<'publishSubmissions'>,
        store: 'apple',
        subjectType: 'app_version',
        targetKey: 'apple:version:ver_demo_1',
        label: 'iOS 1.2.0',
        state: {
          kind: 'live',
          liveAt: now - 2 * 86_400_000,
          rawStoreState: 'READY_FOR_DISTRIBUTION',
        },
        updatedAt: now - 2 * 86_400_000,
      },
    ],
    events: [
      {
        _id: 'ev_1' as Id<'publishEvents'>,
        store: 'apple',
        kind: 'dry_run',
        status: 'passed',
        title: 'Dry run passed (2 staged changes)',
        source: 'cli',
        createdAt: now - 2 * 60_000,
      },
      {
        _id: 'ev_2' as Id<'publishEvents'>,
        store: 'apple',
        kind: 'status',
        status: 'live',
        title: 'iOS 1.2.0: live',
        body: 'Apple webhook confirmed READY_FOR_DISTRIBUTION.',
        source: 'apple_webhook',
        createdAt: now - 2 * 86_400_000,
      },
      {
        _id: 'ev_3' as Id<'publishEvents'>,
        store: 'play',
        kind: 'edit',
        status: 'draft',
        title:
          'Staged 5 changes (listing.title, listing.shortDescription, listing.fullDescription, track.releaseNotes, details.contactEmail)',
        source: 'cli',
        createdAt: now - 5 * 60_000,
      },
    ],
    mediaUrls: {},
  }
}

function StorePreviewBody({
  app,
  store,
  overview,
  onSyncStore,
  onConnectStore,
  onCheckSub,
}: {
  app: AppItem
  store: StoreKind
  overview: PublishOverview | null | undefined
  onSyncStore?: () => Promise<{ ok: boolean; errors: string[] }>
  onConnectStore?: () => Promise<{ status: string; message: string }>
  onCheckSub?: (submissionId: Id<'publishSubmissions'>) => Promise<{ ok: boolean; message: string }>
}) {
  const ws = useWorkspace()

  const [selectedLocale, setSelectedLocale] = useState<string | undefined>(undefined)
  const [selectedPlatform, setSelectedPlatform] = useState<string | undefined>(undefined)
  const [submitGuideOpen, setSubmitGuideOpen] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [checkingSubId, setCheckingSubId] = useState<string | null>(null)
  const [copiedUrl, setCopiedUrl] = useState(false)
  const copyUrlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (copyUrlTimerRef.current) clearTimeout(copyUrlTimerRef.current)
    },
    [],
  )

  const model = useMemo(
    () =>
      overview ? buildStorePreviewModel(overview, store, selectedLocale, selectedPlatform) : null,
    [overview, store, selectedLocale, selectedPlatform],
  )

  const storeName = store === 'apple' ? 'App Store' : 'Google Play'
  const previewUrl = appStorePreviewUrl(app._id, store)

  const handleSync = async () => {
    if (!onSyncStore) {
      ws.showToast('Sign in to sync live store listings')
      return
    }
    setSyncing(true)
    try {
      const res = await onSyncStore()
      ws.showToast(
        res.ok ? `Synced ${storeName} listing` : res.errors[0] || 'Sync finished with warnings',
        res.ok ? 'success' : 'error',
      )
    } catch (err) {
      ws.showToast(err instanceof Error ? err.message : 'Sync failed', 'error')
    } finally {
      setSyncing(false)
    }
  }

  const handleConnect = async () => {
    if (!onConnectStore) {
      ws.showToast('Sign in to connect store credentials')
      return
    }
    setConnecting(true)
    try {
      const res = await onConnectStore()
      ws.showToast(res.message, res.status === 'connected' ? 'success' : 'neutral')
      if (res.status === 'connected') setSubmitGuideOpen(false)
    } catch (err) {
      ws.showToast(err instanceof Error ? err.message : 'Connect failed', 'error')
    } finally {
      setConnecting(false)
    }
  }

  const handleCheckSubmission = async (submissionId: Id<'publishSubmissions'>) => {
    if (!onCheckSub) {
      ws.showToast('Sign in to poll live submissions')
      return
    }
    setCheckingSubId(submissionId)
    try {
      const res = await onCheckSub(submissionId)
      ws.showToast(res.message, res.ok ? 'success' : 'error')
    } catch (err) {
      ws.showToast(err instanceof Error ? err.message : 'Status check failed', 'error')
    } finally {
      setCheckingSubId(null)
    }
  }

  return (
    <div
      className={cn(
        'mx-auto box-border flex w-full max-w-[860px] flex-col gap-5 px-4 pt-3',
        platform === 'android'
          ? 'pb-[calc(28px+env(safe-area-inset-bottom,0px))]'
          : 'pb-[calc(96px+env(safe-area-inset-bottom,0px))] md:pb-12',
      )}
    >
      <NoIndexHead title={`${app.name} · ${storeName} Preview — Disposabl`} />

      {/* Sticky Studio Preview Bar */}
      <div className="sticky top-0 z-20 -mx-4 flex flex-wrap items-center justify-between gap-2 border-b border-ds-border bg-ds-bg px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => ws.openAppSection(app, 'details')}
            aria-label={`Back to ${app.name}`}
            className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-ds-border bg-transparent px-3 text-xs font-medium text-ds-ink-secondary hover:bg-ds-hover hover:text-ds-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus sm:min-h-9 sm:px-2.5"
          >
            <Glyph name="back" size={13} />
            <span className="max-w-[110px] truncate">{app.name}</span>
          </button>

          <Segmented
            aria-label="Store preview switcher"
            value={store}
            options={[
              { value: 'apple' as const, label: 'App Store' },
              { value: 'play' as const, label: 'Play Store' },
            ]}
            className="w-auto shrink-0"
            onChange={(next) =>
              ws.openAppSection(app, next === 'apple' ? 'app-store' : 'play-store')
            }
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {store === 'apple' && model && model.platforms.length > 1 ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label="Preview platform"
                className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-lg border border-ds-border bg-ds-surface px-3 text-xs font-medium text-ds-ink hover:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus sm:min-h-8 sm:px-2.5"
              >
                <span className="max-w-[110px] truncate">
                  {formatPlatformLabel(model.selectedPlatform)}
                </span>
                <Glyph name="chevron-right" size={11} color="var(--ds-ink-muted)" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup
                  value={model.selectedPlatform}
                  onValueChange={(next) => {
                    hapticSelection()
                    setSelectedPlatform(next)
                  }}
                >
                  {model.platforms.map((plat) => (
                    <DropdownMenuRadioItem key={plat} value={plat}>
                      {formatPlatformLabel(plat)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}

          {model && model.locales.length > 1 ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label="Preview locale"
                className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-lg border border-ds-border bg-ds-surface px-3 text-xs font-medium text-ds-ink hover:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus sm:min-h-8 sm:px-2.5"
              >
                <span className="max-w-[140px] truncate">{formatLocaleLabel(model.locale)}</span>
                <Glyph name="chevron-right" size={11} color="var(--ds-ink-muted)" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup
                  value={model.locale}
                  onValueChange={(next) => {
                    hapticSelection()
                    setSelectedLocale(next)
                  }}
                >
                  {model.locales.map((loc) => (
                    <DropdownMenuRadioItem key={loc} value={loc}>
                      {formatLocaleLabel(loc)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}

          <button
            type="button"
            onClick={() => {
              hapticSelection()
              void copyText(previewUrl)
              setCopiedUrl(true)
              if (copyUrlTimerRef.current) clearTimeout(copyUrlTimerRef.current)
              copyUrlTimerRef.current = setTimeout(() => setCopiedUrl(false), 1600)
            }}
            className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-lg border border-ds-border bg-transparent px-3 text-xs font-medium text-ds-ink-secondary hover:bg-ds-hover hover:text-ds-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus sm:min-h-8 sm:px-2.5"
          >
            <Glyph name={copiedUrl ? 'check' : 'copy'} size={12} />
            <span>{copiedUrl ? 'URL copied' : 'Copy preview URL'}</span>
          </button>

          {model?.isConnected ? (
            <Button
              size="sm"
              variant="outline"
              disabled={syncing}
              onClick={() => void handleSync()}
              className="min-h-11 px-3 text-xs sm:min-h-8 sm:px-2.5"
            >
              {syncing ? 'Syncing…' : 'Sync live'}
            </Button>
          ) : null}
        </div>
      </div>

      {/* Live / Pending summary strip when live */}
      {model?.isLive && model.pendingFieldCount > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[light-dark(rgba(180,83,9,0.28),rgba(251,191,36,0.32))] bg-[light-dark(rgba(254,243,199,0.45),rgba(120,53,15,0.18))] px-3.5 py-2.5 text-xs">
          <div className="flex items-start gap-2.5 text-ds-ink">
            <span
              aria-hidden="true"
              className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[light-dark(#b45309,#f59e0b)] text-[11px] font-bold text-white"
            >
              !
            </span>
            <span>
              <strong>
                {model.pendingFieldCount} pending update{model.pendingFieldCount === 1 ? '' : 's'}
              </strong>{' '}
              {model.draftStatus === 'submitted'
                ? 'submitted (in review)'
                : `staged (${model.draftStatus === 'dry_run_passed' ? 'dry-run passed' : model.draftStatus})`}
              . Hover or tap any <strong>!</strong> mark below to inspect before → after details.
            </span>
          </div>
          <span className="font-mono text-[11px] text-ds-ink-muted">
            disposabl publish submit --app {app.slug} --store {store}
          </span>
        </div>
      ) : null}

      {model?.syncError ? (
        <div
          role="alert"
          className="rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
        >
          Last {storeName} sync error: {model.syncError}
        </div>
      ) : null}

      {overview === undefined ? (
        <div className="flex min-h-[320px] items-center justify-center">
          <DisposablLoader label={`Loading ${storeName} preview`} />
        </div>
      ) : overview === null || !model ? (
        <div className="rounded-2xl border border-ds-border bg-ds-surface p-6 text-center text-sm text-ds-ink-muted">
          Sign in with access to this app to view its {storeName} preview.
        </div>
      ) : (
        <>
          {store === 'apple' ? (
            <AppleStorefront
              app={app}
              overview={overview}
              model={model}
              onOpenSubmitGuide={() => setSubmitGuideOpen(true)}
            />
          ) : (
            <PlayStorefront
              app={app}
              overview={overview}
              model={model}
              onOpenSubmitGuide={() => setSubmitGuideOpen(true)}
            />
          )}

          <SubmissionsAndLogSection
            store={store}
            overview={overview}
            onCheckSubmission={(id) => void handleCheckSubmission(id)}
            checkingId={checkingSubId}
          />

          <p className="m-0 text-center text-[11.5px] text-ds-ink-muted">
            Read-only private preview — stage edits, run dry-runs, and submit via{' '}
            <code className="font-mono text-ds-ink-secondary">disposabl publish</code> CLI or MCP.
          </p>

          <SubmissionGuideDialog
            open={submitGuideOpen}
            onOpenChange={setSubmitGuideOpen}
            store={store}
            overview={overview}
            model={model}
            onOpenConnections={() => {
              setSubmitGuideOpen(false)
              ws.openConnectionsModal('overview')
            }}
            onConnectNow={() => void handleConnect()}
            connecting={connecting}
          />
        </>
      )}
    </div>
  )
}

function LiveStorePreview({ app, store }: { app: AppItem; store: StoreKind }) {
  const overview = useQuery(api.publish.index.get, { appId: app._id as Id<'apps'> }) as
    PublishOverview | null | undefined
  const syncStore = useAction(api.publish.index.sync)
  const connectStore = useAction(api.publish.index.connect)
  const checkSub = useAction(api.publish.index.checkSubmission)
  return (
    <StorePreviewBody
      app={app}
      store={store}
      overview={overview}
      onSyncStore={() => syncStore({ appId: app._id as Id<'apps'>, store })}
      onConnectStore={() => connectStore({ appId: app._id as Id<'apps'>, store })}
      onCheckSub={(submissionId) => checkSub({ submissionId })}
    />
  )
}

export function StorePreviewWorkspace({ app, store }: { app: AppItem; store: StoreKind }) {
  const isLiveApp = useIsLiveApp(app)
  const demoOverview = useMemo(
    () => (isLiveApp ? null : buildDemoPublishOverview(app)),
    [app, isLiveApp],
  )
  return isLiveApp ? (
    <LiveStorePreview app={app} store={store} />
  ) : (
    <StorePreviewBody app={app} store={store} overview={demoOverview} />
  )
}
