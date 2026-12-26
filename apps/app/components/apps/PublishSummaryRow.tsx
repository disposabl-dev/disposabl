import { useQuery } from 'convex/react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import {
  getDemoPublishingSummary,
  statusMeta,
  type AppPublishingSummary,
  type StoreKind,
  type StoreSummaryItem,
} from '../../lib/publishingData'
import { canUseLiveConvex } from '../../lib/workspaceData'
import type { AppItem } from '../../lib/types'
import { Glyph, PlatformIcon } from '../design/Icons'

function pillToneClass(tone: 'neutral' | 'amber' | 'emerald' | 'blue' | 'error') {
  return `ds-publish-pill is-${tone}`
}

function storeShortText(item: StoreSummaryItem): string {
  if (!item.configured) return 'Set up'
  if (item.status) {
    if (item.status === 'reviewing') return 'In review'
    if (item.status === 'approved') return 'Approved'
    const meta = statusMeta(item.status)
    if (item.status === 'rolling_out' && item.rolloutPercent) {
      return `${item.rolloutPercent}%`
    }
    if (item.status === 'live' && item.versionName) {
      return `v${item.versionName}`
    }
    return meta.label
  }
  if (item.liveVersionName) return `v${item.liveVersionName}`
  return 'Ready'
}

function SummaryContent({
  app,
  summary,
  onOpenPublish,
}: {
  app: AppItem
  summary: AppPublishingSummary | null | undefined
  onOpenPublish: (initialStore?: StoreKind) => void
}) {
  const supportsApple = app.platforms.includes('ios')
  const supportsPlay = app.platforms.includes('android')
  if (!supportsApple && !supportsPlay) return null

  const apple = summary?.apple ?? { configured: false }
  const play = summary?.play ?? { configured: false }
  const hasReview = Boolean(summary?.hasReviewInProgress)
  const hasAction = Boolean(summary?.hasActionNeeded)
  const anyConfigured = (supportsApple && apple.configured) || (supportsPlay && play.configured)

  const headline = hasAction
    ? apple.status === 'rejected' || play.status === 'rejected'
      ? 'Store update rejected'
      : apple.status === 'approved' || play.status === 'approved'
        ? 'Approved — ready to go live'
        : 'Store needs info'
    : hasReview
      ? 'Review in progress'
      : anyConfigured
        ? 'App Stores'
        : 'Publish to App Stores'

  const subline = hasReview
    ? 'Not live yet'
    : !anyConfigured
      ? 'Connect Apple & Google Play'
      : undefined

  const defaultStore: StoreKind = supportsApple ? 'apple' : 'play'

  return (
    <button
      type="button"
      className={`ds-btn ds-publish-summary${hasAction ? ' is-action' : hasReview ? ' is-review' : ''}`}
      aria-label={`Open store publishing for ${app.name}`}
      onClick={() =>
        onOpenPublish(
          supportsApple &&
            (apple.status === 'rejected' ||
              apple.status === 'approved' ||
              apple.status === 'additional_review')
            ? 'apple'
            : supportsPlay &&
                (play.status === 'rejected' ||
                  play.status === 'approved' ||
                  play.status === 'additional_review')
              ? 'play'
              : defaultStore,
        )
      }
    >
      <div className="ds-col" style={{ gap: 2, minWidth: 0, flex: 1 }}>
        <div className="ds-row" style={{ gap: 7, minWidth: 0 }}>
          {hasAction ? (
            <Glyph
              name={apple.status === 'approved' || play.status === 'approved' ? 'check' : 'alert'}
              size={14}
              color={
                apple.status === 'approved' || play.status === 'approved'
                  ? 'var(--ds-emerald)'
                  : 'var(--ds-error)'
              }
            />
          ) : hasReview ? (
            <Glyph name="clock" size={14} color="var(--ds-amber)" />
          ) : (
            <Glyph name="share" size={14} color="var(--ds-ink-secondary)" />
          )}
          <span className="ds-truncate" style={{ fontSize: 13.5, fontWeight: 620 }}>
            {headline}
          </span>
        </div>
        {subline ? (
          <span style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)', paddingLeft: 21 }}>
            {subline}
          </span>
        ) : null}
      </div>

      <div className="ds-row" style={{ gap: 6, flexShrink: 0 }}>
        {supportsApple ? (
          <span
            className={pillToneClass(apple.configured ? statusMeta(apple.status).tone : 'neutral')}
          >
            <PlatformIcon platform="ios" size={11.5} />
            <span>{storeShortText(apple)}</span>
          </span>
        ) : null}
        {supportsPlay ? (
          <span
            className={pillToneClass(play.configured ? statusMeta(play.status).tone : 'neutral')}
          >
            <PlatformIcon platform="google-play" size={11.5} />
            <span>{storeShortText(play)}</span>
          </span>
        ) : null}
        <Glyph name="chevron-right" size={14} color="var(--ds-ink-muted)" />
      </div>
    </button>
  )
}

function LivePublishSummaryRow({
  app,
  onOpenPublish,
}: {
  app: AppItem
  onOpenPublish: (initialStore?: StoreKind) => void
}) {
  const live = useQuery(api.publishing.index.getSummary, { appId: app._id as Id<'v2Apps'> })
  return (
    <SummaryContent
      app={app}
      summary={live as AppPublishingSummary | null | undefined}
      onOpenPublish={onOpenPublish}
    />
  )
}

export function PublishSummaryRow({
  app,
  isDemo,
  isAuthenticated,
  onOpenPublish,
}: {
  app: AppItem
  isDemo: boolean
  isAuthenticated: boolean
  onOpenPublish: (initialStore?: StoreKind) => void
}) {
  if (
    !isDemo &&
    isAuthenticated &&
    canUseLiveConvex() &&
    !app._id.startsWith('sample_') &&
    !app._id.startsWith('local_')
  ) {
    return <LivePublishSummaryRow app={app} onOpenPublish={onOpenPublish} />
  }
  return (
    <SummaryContent
      app={app}
      summary={getDemoPublishingSummary(app._id)}
      onOpenPublish={onOpenPublish}
    />
  )
}
