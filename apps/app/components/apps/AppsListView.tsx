import { useMcpApp } from '@disposabl/kit/client/mcp'
import { platform as currentPlatform } from 'one'
import type { ReactNode } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { orderedAppPlatforms, PLATFORM_DISPLAY_NAMES } from '../../lib/appDistribution'
import {
  formatRelativeTime,
  type AppAccessLevel,
  type AppVisibility,
  type DeploymentStatus,
  type DeploymentType,
  type PlatformKey,
} from '../../lib/types'
import { cn } from '@disposabl/kit/client/ui/utils'
import { AppGlyphTile, DisposablInlineLoader } from '../design/Brand'
import { Glyph, PlatformIcon, PlatformStatusGlyph } from '../design/Icons'
import { DEV_PLATFORM_OPTIONS, PlatformFilterDropdown } from '../design/PlatformSelector'

export type AppsListDeploymentSummary = {
  _id?: string
  _creationTime?: number
  platform: PlatformKey
  status: DeploymentStatus
  type?: DeploymentType
  commitSha?: string
  url?: string
  errorMessage?: string
  updatedAt?: number
  artifacts?: Array<{ fileId: string; name: string; url?: string }>
}

export type AppsListViewItem = {
  _id: string
  name: string
  slug: string
  packageName?: string
  iconUrl?: string
  platforms: PlatformKey[]
  url?: string
  githubOwner?: string
  githubRepoName?: string
  visibility?: AppVisibility
  access?: AppAccessLevel
  _creationTime: number
  lastActivityAt?: number
  deployments?: AppsListDeploymentSummary[]
}

type AppDetailPayload = {
  app: AppsListViewItem
  deployments: AppsListDeploymentSummary[]
  deploymentsLoaded?: boolean
}

type McpV2App = {
  appId: string
  name: string
  slug: string
  packageName?: string
  iconUrl?: string
  platforms: PlatformKey[]
  url?: string
  github?: { owner: string; repoName: string }
  visibility?: AppVisibility
  access?: AppAccessLevel
  createdAt: number
}

type McpV2Summary = {
  app: McpV2App
  deployments: AppsListDeploymentSummary[]
  lastActivityAt?: number
}

const BTN_BASE =
  'inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 font-sans select-none transition-colors duration-[140ms] ease-ds motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus disabled:cursor-default disabled:opacity-40 active:opacity-80'
const GHOST_ICON = cn(
  BTN_BASE,
  'h-10 w-10 min-h-10 min-w-10 sm:h-8 sm:w-8 sm:min-h-8 sm:min-w-8 rounded-lg border-0 bg-transparent text-ds-ink-secondary hover:bg-ds-hover hover:text-ds-ink',
)
const PRIMARY_PILL = cn(
  BTN_BASE,
  'min-h-11 sm:min-h-9 rounded-lg border-0 bg-ds-inverse px-4 text-[13px] font-medium text-ds-inverse-ink hover:opacity-90',
)
const SECONDARY_PILL = cn(
  BTN_BASE,
  'min-h-11 sm:min-h-9 rounded-lg border border-ds-border bg-ds-surface-2 px-3 text-[13px] font-medium text-ds-ink hover:bg-ds-surface-3',
)
const ROW_CLASS =
  'relative flex w-full min-h-14 flex-row flex-wrap @[520px]:flex-nowrap items-center justify-between gap-x-3 gap-y-2 border-b border-ds-border text-start box-border transition-colors duration-[140ms] ease-ds hover:bg-ds-hover motion-reduce:transition-none'

const isV2App = (v: unknown): v is McpV2App =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as { appId?: unknown }).appId === 'string' &&
  typeof (v as { slug?: unknown }).slug === 'string' &&
  Array.isArray((v as { platforms?: unknown }).platforms)

const isV2Summary = (v: unknown): v is McpV2Summary =>
  typeof v === 'object' &&
  v !== null &&
  'app' in v &&
  isV2App((v as { app?: unknown }).app) &&
  Array.isArray((v as { deployments?: unknown }).deployments)

function toViewItem(
  app: McpV2App,
  deployments?: AppsListDeploymentSummary[],
  lastActivityAt?: number,
): AppsListViewItem {
  return {
    _id: app.appId,
    name: app.name,
    slug: app.slug,
    ...(app.packageName ? { packageName: app.packageName } : {}),
    ...(app.iconUrl ? { iconUrl: app.iconUrl } : {}),
    platforms: app.platforms,
    ...(app.url ? { url: app.url } : {}),
    ...(app.github ? { githubOwner: app.github.owner, githubRepoName: app.github.repoName } : {}),
    ...(app.visibility ? { visibility: app.visibility } : {}),
    ...(app.access ? { access: app.access } : {}),
    _creationTime: app.createdAt,
    ...(lastActivityAt !== undefined ? { lastActivityAt } : {}),
    ...(deployments ? { deployments } : {}),
  }
}

function itemIssue(deployments?: AppsListDeploymentSummary[]): 'building' | 'error' | null {
  if (!deployments?.length) return null
  if (deployments.some((d) => d.status === 'error' || d.status === 'failed')) return 'error'
  if (deployments.some((d) => d.status === 'building' || d.status === 'pending')) return 'building'
  return null
}

function InlineAppDetail({
  detail,
  busy,
  onBack,
  onRefresh,
  onOpenUrl,
}: {
  detail: AppDetailPayload
  busy: boolean
  onBack: () => void
  onRefresh: () => void
  onOpenUrl: (url: string) => void
}) {
  const { app, deployments } = detail
  const liveUrl =
    deployments.find((d) => d.platform === 'web' && d.status === 'success' && d.url)?.url ?? app.url
  return (
    <main className="@container mx-auto flex w-full max-w-full flex-col gap-3 p-3 box-border">
      <div className="flex items-center justify-between gap-2.5">
        <button type="button" className={GHOST_ICON} aria-label="Back to apps" onClick={onBack}>
          <Glyph name="back" size={16} />
        </button>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className={GHOST_ICON}
            aria-label="Refresh app"
            disabled={busy}
            onClick={onRefresh}
          >
            <Glyph name="refresh" size={14} />
          </button>
          {liveUrl ? (
            <button
              type="button"
              className={cn(PRIMARY_PILL, 'min-h-11 sm:min-h-8 px-3 text-xs')}
              onClick={() => onOpenUrl(liveUrl)}
            >
              <span>Open</span>
              <Glyph name="external" size={12.5} />
            </button>
          ) : null}
        </div>
      </div>
      <div className="flex items-center gap-3">
        <AppGlyphTile name={app.name} slug={app.slug} iconUrl={app.iconUrl} size={40} />
        <h1 className="m-0 text-lg font-semibold text-ds-ink">{app.name}</h1>
      </div>
      <div className="flex w-full flex-col border-t border-ds-border">
        {detail.deploymentsLoaded === false ? (
          <div className="flex items-center gap-2 px-1 py-4">
            <DisposablInlineLoader />
            <span className="text-[13px] text-ds-ink-muted">Loading builds…</span>
          </div>
        ) : !deployments.length ? (
          <div className="px-1 py-4 text-[13px] text-ds-ink-muted">No builds yet.</div>
        ) : (
          deployments.map((dep, idx) => (
            <div key={dep._id ?? `${dep.platform}-${idx}`} className={cn(ROW_CLASS, 'px-2 py-3')}>
              <div className="flex items-center gap-2.5">
                <PlatformIcon platform={dep.platform} size={15} />
                <span className="text-sm font-semibold capitalize text-ds-ink">{dep.platform}</span>
                {dep.status === 'building' || dep.status === 'pending' ? (
                  <DisposablInlineLoader />
                ) : dep.status === 'error' || dep.status === 'failed' ? (
                  <span className="text-xs text-ds-error">{dep.errorMessage || 'Failed'}</span>
                ) : null}
              </div>
              {dep.url ? (
                <button
                  type="button"
                  className={GHOST_ICON}
                  aria-label={`Open ${dep.platform}`}
                  onClick={() => onOpenUrl(dep.url!)}
                >
                  <Glyph name="external" size={14} />
                </button>
              ) : null}
            </div>
          ))
        )}
      </div>
    </main>
  )
}

export type AppsListViewProps<T extends AppsListViewItem = AppsListViewItem> = {
  apps?: readonly T[]
  loading?: boolean
  loadingSlot?: ReactNode
  compact?: boolean
  selectedSlug?: string | null
  onSelectApp?: (app: T) => void
  onPlatformClick?: (app: T, platform: PlatformKey) => void
  onOpenUrl?: (url: string) => void
  onCreateApp?: () => void
  onBuildInChat?: () => void
  onRefresh?: () => void
  refreshing?: boolean
  onSelectionFeedback?: () => void
  renderCover?: (app: T) => ReactNode
  renderSearchInput?: (props: { value: string; onChange: (value: string) => void }) => ReactNode
  renderRowWrapper?: (app: T, row: ReactNode) => ReactNode
}

export function AppsListView<T extends AppsListViewItem>({
  apps: appsProp,
  loading: loadingProp = false,
  loadingSlot,
  compact: compactProp,
  selectedSlug,
  onSelectApp,
  onPlatformClick,
  onOpenUrl,
  onCreateApp,
  onBuildInChat,
  onSelectionFeedback,
  renderCover,
  renderSearchInput,
  renderRowWrapper,
}: AppsListViewProps<T>) {
  const mcp = useMcpApp<McpV2Summary[] | McpV2Summary | McpV2App>()
  const [mcpApps, setMcpApps] = useState<AppsListViewItem[] | null>(null)
  const [mcpDetail, setMcpDetail] = useState<AppDetailPayload | null>(null)
  const hydratedSlugRef = useRef<string | null>(null)
  const [query, setQuery] = useState('')
  const [platformFilter, setPlatformFilter] = useState<PlatformKey | 'all'>('all')

  useEffect(() => {
    if (!mcp) return
    if (Array.isArray(mcp.data) && mcp.data.every(isV2Summary)) {
      hydratedSlugRef.current = null
      setMcpApps(
        mcp.data.map((entry) => toViewItem(entry.app, entry.deployments, entry.lastActivityAt)),
      )
      setMcpDetail(null)
    } else if (isV2Summary(mcp.data)) {
      const app = toViewItem(mcp.data.app, mcp.data.deployments, mcp.data.lastActivityAt)
      hydratedSlugRef.current = app.slug
      setMcpDetail({ app, deployments: mcp.data.deployments, deploymentsLoaded: true })
      setMcpApps((prev) =>
        prev ? prev.map((item) => (item._id === app._id ? { ...item, ...app } : item)) : prev,
      )
    } else if (isV2App(mcp.data)) {
      const app = toViewItem(mcp.data)
      const needsHydrate = hydratedSlugRef.current !== app.slug
      setMcpDetail((prev) =>
        prev?.app._id === app._id && prev.deploymentsLoaded
          ? { app, deployments: prev.deployments, deploymentsLoaded: true }
          : { app, deployments: [], deploymentsLoaded: !needsHydrate },
      )
      if (needsHydrate) {
        hydratedSlugRef.current = app.slug
        const markLoaded = () =>
          setMcpDetail((prev) =>
            prev?.app._id === app._id ? { ...prev, deploymentsLoaded: true } : prev,
          )
        void mcp
          .callTool('apps_getBySlug', { slug: app.slug })
          .then((res) => {
            if (!isV2Summary(res)) markLoaded()
          })
          .catch(markLoaded)
      }
    }
  }, [mcp?.data])

  const apps = (appsProp ?? mcpApps ?? []) as readonly T[]
  const loading = appsProp !== undefined ? loadingProp : Boolean(mcp && !mcp.isConnected)
  const compact = compactProp ?? Boolean(mcp)
  const handleSelectApp =
    onSelectApp ??
    (mcp ? (app: T) => void mcp.callTool('apps_getBySlug', { slug: app.slug }) : undefined)

  const filteredApps = useMemo(() => {
    const q = query.trim().toLowerCase()
    return apps
      .filter(
        (app) =>
          (!q || app.name.toLowerCase().includes(q) || app.slug.toLowerCase().includes(q)) &&
          (platformFilter === 'all' || app.platforms.includes(platformFilter)),
      )
      .sort((a, b) => (b.lastActivityAt ?? b._creationTime) - (a.lastActivityAt ?? a._creationTime))
  }, [apps, platformFilter, query])

  const availableExtraFilters = useMemo(
    () => DEV_PLATFORM_OPTIONS.filter((f) => apps.some((a) => a.platforms.includes(f.key))),
    [apps],
  )

  if (mcp && mcpDetail) {
    return (
      <InlineAppDetail
        detail={mcpDetail}
        busy={mcp.busy}
        onBack={() => (mcpApps ? setMcpDetail(null) : void mcp.callTool('apps_list', {}))}
        onRefresh={() => void mcp.callTool('apps_getBySlug', { slug: mcpDetail.app.slug })}
        onOpenUrl={mcp.openLink}
      />
    )
  }

  return (
    <main
      className={cn(
        '@container mx-auto flex w-full flex-col box-border',
        compact
          ? 'max-w-full gap-3 p-3'
          : currentPlatform === 'android'
            ? 'max-w-[780px] gap-4 p-4 pb-[calc(24px+env(safe-area-inset-bottom,0px))] md:pb-10'
            : 'max-w-[780px] gap-4 p-4 pb-[calc(96px+env(safe-area-inset-bottom,0px))] md:pb-10',
      )}
    >
      {mcp?.error ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2.5 rounded-[14px] bg-ds-error-soft px-3 py-2.5 text-[13px] text-ds-error"
        >
          {mcp.error}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-h-9 min-w-[140px] flex-[1_1_160px] items-center gap-2 rounded-lg border border-ds-border-strong bg-ds-surface px-3 box-border">
          <Glyph name="search" size={16} color="var(--ds-ink-muted)" />
          {renderSearchInput ? (
            renderSearchInput({ value: query, onChange: setQuery })
          ) : (
            <input
              type="text"
              size={1}
              aria-label="Search apps"
              placeholder="Search apps"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="min-h-9 w-full min-w-0 flex-1 border-0 bg-transparent font-sans text-[13px] text-ds-ink caret-ds-ink focus:outline-none"
            />
          )}
          {query ? (
            <button
              type="button"
              className={cn(
                BTN_BASE,
                'h-7 w-7 rounded-md border-0 bg-transparent text-ds-ink-muted hover:text-ds-ink',
              )}
              aria-label="Clear search"
              onClick={() => setQuery('')}
            >
              <Glyph name="close" size={14} />
            </button>
          ) : currentPlatform === 'macos' || currentPlatform === 'web' ? (
            <kbd
              className="hidden min-[720px]:inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded border border-ds-border bg-ds-surface-2 px-1 font-mono text-[11px] leading-none text-ds-ink-muted"
              aria-hidden="true"
            >
              ⌘K
            </kbd>
          ) : null}
        </div>

        <PlatformFilterDropdown
          value={platformFilter}
          extraOptions={availableExtraFilters}
          onChange={(next) => {
            onSelectionFeedback?.()
            setPlatformFilter(next)
          }}
        />

        {onCreateApp ? (
          <button
            type="button"
            className={cn(PRIMARY_PILL, 'gap-1.5 px-3')}
            aria-label="Create new app"
            onClick={onCreateApp}
          >
            <Glyph name="plus" size={16} />
          </button>
        ) : null}
      </div>

      {loading ? (
        <div
          className="flex w-full flex-col border-t border-ds-border"
          role="status"
          aria-label="Loading apps"
        >
          {loadingSlot ? (
            <div className="flex justify-center p-9">{loadingSlot}</div>
          ) : (
            [0, 1, 2].map((i) => (
              <div key={i} className={cn(ROW_CLASS, 'pointer-events-none px-2 py-3')}>
                <div className="flex items-center gap-3">
                  <div className="h-[38px] w-[38px] animate-pulse rounded-[11px] bg-ds-surface-2 motion-reduce:animate-none" />
                  <div className="flex flex-col gap-1.5">
                    <div className="h-[13px] w-[124px] animate-pulse rounded-lg bg-ds-surface-2 motion-reduce:animate-none" />
                    <div className="h-2.5 w-16 animate-pulse rounded-lg bg-ds-surface-2 motion-reduce:animate-none" />
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      ) : !filteredApps.length ? (
        <div
          className={cn(
            'flex flex-col items-center gap-3 rounded-xl bg-ds-surface-2 text-center',
            compact ? 'px-4 py-6' : 'px-5 py-10',
          )}
        >
          <Glyph name="apps" size={24} color="var(--ds-ink-muted)" />
          <div className="text-[15px] font-semibold text-ds-ink">
            {apps.length === 0 ? 'No apps yet' : 'No matching apps'}
          </div>
          {onCreateApp || onBuildInChat ? (
            <div className="flex items-center gap-2">
              {onCreateApp ? (
                <button type="button" className={PRIMARY_PILL} onClick={onCreateApp}>
                  <Glyph name="plus" size={14} />
                  <span>New app</span>
                </button>
              ) : null}
              {onBuildInChat ? (
                <button type="button" className={SECONDARY_PILL} onClick={onBuildInChat}>
                  <Glyph name="chat" size={14} />
                  <span>Chat</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="flex w-full flex-col border-t border-ds-border">
          {filteredApps.map((app) => {
            const issue = itemIssue(app.deployments)
            const selected = selectedSlug === app._id || selectedSlug === app.slug
            const isStoreMobile = currentPlatform === 'ios' || currentPlatform === 'android'
            const rowPlatforms = orderedAppPlatforms(app.platforms, app.deployments).filter(
              (plat) => !(isStoreMobile && plat === 'macos'),
            )
            const handlePlatPress = (plat: PlatformKey) => {
              onSelectionFeedback?.()
              if (onPlatformClick) return onPlatformClick(app, plat)
              const dep = app.deployments?.find((d) => d.platform === plat)
              const url = dep?.url ?? (plat === 'web' ? app.url : undefined)
              if (url && (onOpenUrl || mcp?.openLink)) (onOpenUrl ?? mcp!.openLink)(url)
              else handleSelectApp?.(app)
            }
            const rowNode = (
              <div
                key={app._id}
                className={cn(
                  ROW_CLASS,
                  selected ? 'rounded-xl bg-ds-selected px-2.5 py-3' : 'px-1.5 py-3',
                )}
              >
                <button
                  type="button"
                  className={cn(
                    'absolute inset-0 h-full w-full cursor-pointer border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus',
                    selected && 'rounded-xl',
                  )}
                  aria-label={`Open ${app.name} details`}
                  onClick={() => {
                    onSelectionFeedback?.()
                    handleSelectApp?.(app)
                  }}
                />
                <div className="pointer-events-none relative z-[1] flex min-w-0 flex-[1_1_180px] flex-row items-center justify-start gap-3 text-start">
                  {renderCover ? (
                    renderCover(app)
                  ) : (
                    <AppGlyphTile name={app.name} slug={app.slug} iconUrl={app.iconUrl} size={40} />
                  )}
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 truncate text-[15px] font-medium text-ds-ink">
                        {app.name}
                      </span>
                      {app.access === 'read' ? (
                        <span className="inline-flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-full border border-ds-border bg-ds-surface-2 px-2 text-[11px] font-medium text-ds-ink-secondary">
                          Read only
                        </span>
                      ) : app.access === 'write' ? (
                        <span className="inline-flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-full bg-ds-blue-soft px-2 text-[11px] font-medium text-ds-blue">
                          Collaborator
                        </span>
                      ) : null}
                    </div>
                    <span className="text-xs tabular-nums text-ds-ink-muted">
                      {formatRelativeTime(app.lastActivityAt ?? app._creationTime)}
                    </span>
                  </div>
                </div>

                <div className="pointer-events-none relative z-[1] flex flex-[0_0_100%] @[520px]:flex-[0_1_auto] flex-row items-center justify-start @[520px]:justify-end gap-1 ps-[52px] @[520px]:ps-0 box-border">
                  <div
                    role="group"
                    aria-label={`${app.name} platforms`}
                    className="flex flex-row flex-wrap items-center justify-start @[520px]:justify-end gap-1"
                  >
                    {rowPlatforms.map((plat) => {
                      const dep = app.deployments?.find((d) => d.platform === plat)
                      const platLabel = PLATFORM_DISPLAY_NAMES[plat] ?? plat
                      return (
                        <button
                          key={plat}
                          type="button"
                          className={cn(
                            BTN_BASE,
                            'pointer-events-auto h-10 w-10 min-h-10 min-w-10 sm:h-8 sm:w-8 sm:min-h-8 sm:min-w-8 rounded-lg border border-transparent bg-transparent text-ds-ink-secondary hover:border-ds-border hover:bg-ds-hover hover:text-ds-ink',
                          )}
                          aria-label={
                            isStoreMobile
                              ? `Open ${app.name} on ${platLabel}`
                              : `Install or open ${app.name} on ${platLabel}`
                          }
                          onClick={() => handlePlatPress(plat)}
                        >
                          <PlatformStatusGlyph platform={plat} status={dep?.status} size={22} />
                        </button>
                      )
                    })}
                  </div>
                  {issue === 'building' && rowPlatforms.length === 0 ? (
                    <DisposablInlineLoader />
                  ) : null}
                  <span
                    aria-hidden="true"
                    className="hidden @[520px]:inline-flex w-5 shrink-0 items-center justify-center text-ds-ink-muted"
                  >
                    <Glyph name="chevron-right" size={14} />
                  </span>
                </div>
              </div>
            )
            return renderRowWrapper ? renderRowWrapper(app, rowNode) : rowNode
          })}
        </div>
      )}
    </main>
  )
}
