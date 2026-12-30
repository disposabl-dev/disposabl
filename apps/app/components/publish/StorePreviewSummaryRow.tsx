import { Badge } from '@disposabl/kit/client/ui'
import { cn } from '@disposabl/kit/client/ui/utils'
import { useQuery } from 'convex/react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import type { PublishOverview } from '../../../../packages/backend/convex/publish/shared'
import type { AppItem } from '../../lib/types'
import { Glyph, PlatformIcon } from '../design/Icons'
import { useIsLiveApp } from '../shared/SettingRow'
import { buildStorePreviewModel } from './storePreviewModel'

function StoreButton({
  store,
  statusLabel,
  statusVariant,
  subline,
  onClick,
}: {
  store: 'apple' | 'play'
  statusLabel: string
  statusVariant: 'success' | 'warning' | 'secondary'
  subline: string
  onClick: () => void
}) {
  const isApple = store === 'apple'
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Open ${isApple ? 'App Store' : 'Google Play'} preview`}
      className="box-border flex min-h-[52px] min-w-0 flex-1 cursor-pointer items-center justify-between gap-2.5 rounded-[13px] border border-ds-border bg-ds-surface-2 px-3 py-2.5 text-start font-sans text-ds-ink select-none transition-colors duration-[140ms] ease-ds hover:border-ds-border-strong hover:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-[7px]">
          <PlatformIcon platform={isApple ? 'ios' : 'android'} size={14} />
          <span className="min-w-0 truncate text-[13.5px] font-semibold">
            {isApple ? 'App Store Preview' : 'Play Store Preview'}
          </span>
        </div>
        <span className="min-w-0 truncate ps-[21px] text-[11.5px] text-ds-ink-muted">
          {subline}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Badge variant={statusVariant}>{statusLabel}</Badge>
        <Glyph name="chevron-right" size={14} color="var(--ds-ink-muted)" />
      </div>
    </button>
  )
}

function summarizeStore(overview: PublishOverview | null | undefined, store: 'apple' | 'play') {
  if (!overview) {
    return {
      label: 'Preview',
      variant: 'secondary' as const,
      subline: 'View store listing preview',
    }
  }
  const model = buildStorePreviewModel(overview, store)
  const pending = model.pendingFieldCount
  const activeSub = overview.submissions.find((s) => s.store === store && s.state.kind !== 'live')
  if (model.isLive) {
    if (pending > 0) {
      return {
        label: `${pending} pending`,
        variant: 'warning' as const,
        subline: 'Live · Pending updates staged',
      }
    }
    if (activeSub) {
      return {
        label: activeSub.state.kind.replaceAll('_', ' '),
        variant: 'warning' as const,
        subline: activeSub.label,
      }
    }
    return {
      label: 'Live',
      variant: 'success' as const,
      subline: model.identifier,
    }
  }
  if (activeSub) {
    return {
      label: activeSub.state.kind.replaceAll('_', ' '),
      variant: 'warning' as const,
      subline: activeSub.label,
    }
  }
  if (model.stagedCount > 0) {
    return {
      label: 'Draft',
      variant: 'warning' as const,
      subline: `${model.stagedCount} staged field${model.stagedCount === 1 ? '' : 's'} · Needs submission`,
    }
  }
  if (model.isConnected) {
    return {
      label: 'Connected',
      variant: 'secondary' as const,
      subline: `${model.identifier} · Not live yet`,
    }
  }
  return {
    label: 'Not submitted',
    variant: 'secondary' as const,
    subline: 'Stage listing via CLI or MCP',
  }
}

function LiveStoreRow({
  app,
  showApple,
  showPlay,
  onOpenStore,
}: {
  app: AppItem
  showApple: boolean
  showPlay: boolean
  onOpenStore: (store: 'app-store' | 'play-store') => void
}) {
  const overview = useQuery(api.publish.index.get, { appId: app._id as Id<'apps'> }) as
    PublishOverview | null | undefined
  const apple = summarizeStore(overview, 'apple')
  const play = summarizeStore(overview, 'play')
  return (
    <div
      className={cn(
        'grid gap-2',
        showApple && showPlay ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1',
      )}
    >
      {showApple ? (
        <StoreButton
          store="apple"
          statusLabel={apple.label}
          statusVariant={apple.variant}
          subline={apple.subline}
          onClick={() => onOpenStore('app-store')}
        />
      ) : null}
      {showPlay ? (
        <StoreButton
          store="play"
          statusLabel={play.label}
          statusVariant={play.variant}
          subline={play.subline}
          onClick={() => onOpenStore('play-store')}
        />
      ) : null}
    </div>
  )
}

export function StorePreviewSummaryRow({
  app,
  onOpenStore,
}: {
  app: AppItem
  onOpenStore: (store: 'app-store' | 'play-store') => void
}) {
  const live = useIsLiveApp(app)
  const showApple = app.platforms.includes('ios') || app.platforms.includes('macos')
  const showPlay = app.platforms.includes('android')
  if (!showApple && !showPlay) return null

  if (!live) {
    return (
      <div
        className={cn(
          'grid gap-2',
          showApple && showPlay ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1',
        )}
      >
        {showApple ? (
          <StoreButton
            store="apple"
            statusLabel="Preview"
            statusVariant="secondary"
            subline="App Store listing preview"
            onClick={() => onOpenStore('app-store')}
          />
        ) : null}
        {showPlay ? (
          <StoreButton
            store="play"
            statusLabel="Preview"
            statusVariant="secondary"
            subline="Google Play listing preview"
            onClick={() => onOpenStore('play-store')}
          />
        ) : null}
      </div>
    )
  }

  return (
    <LiveStoreRow app={app} showApple={showApple} showPlay={showPlay} onOpenStore={onOpenStore} />
  )
}
