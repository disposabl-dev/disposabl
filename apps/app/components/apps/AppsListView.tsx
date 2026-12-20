import { useMcpApp } from '@disposabl/kit/client/mcp'
import type { ReactNode } from 'react'
import { useEffect, useMemo, useState } from 'react'
import { orderedAppPlatforms, PLATFORM_DISPLAY_NAMES } from '../../lib/appDistribution'
import {
  formatRelativeTime,
  type DeploymentStatus,
  type DeploymentType,
  type PlatformKey,
} from '../../lib/types'
import { AppGlyphTile, DisposablInlineLoader } from '../design/Brand'
import { Glyph, PlatformIcon, PlatformStatusGlyph } from '../design/Icons'

const CORE_PLATFORM_FILTERS: ReadonlyArray<{ id: PlatformKey | 'all'; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'web', label: 'Web' },
  { id: 'ios', label: 'iOS' },
  { id: 'android', label: 'Android' },
  { id: 'macos', label: 'Mac' },
]

export const EXTRA_PLATFORM_FILTERS: ReadonlyArray<{ id: PlatformKey; label: string }> = [
  { id: 'mcp', label: 'MCP' },
  { id: 'api', label: 'API' },
  { id: 'cli', label: 'CLI' },
  { id: 'sdk', label: 'SDK' },
  { id: 'claude-plugin', label: 'Claude' },
  { id: 'codex-plugin', label: 'Codex' },
]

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
  platforms: PlatformKey[]
  url?: string
  githubOwner?: string
  githubRepoName?: string
  _creationTime: number
  lastActivityAt?: number
  deployments?: AppsListDeploymentSummary[]
}

type AppDetailPayload = { app: AppsListViewItem; deployments: AppsListDeploymentSummary[] }

const isDetailPayload = (v: unknown): v is AppDetailPayload =>
  typeof v === 'object' &&
  v !== null &&
  'app' in v &&
  typeof (v as { app?: unknown }).app === 'object' &&
  (v as { app?: unknown }).app !== null &&
  Array.isArray((v as { deployments?: unknown }).deployments)

const isAppsArray = (v: unknown): v is AppsListViewItem[] =>
  Array.isArray(v) &&
  v.every(
    (i) =>
      typeof i === 'object' &&
      i !== null &&
      typeof (i as { _id?: unknown })._id === 'string' &&
      typeof (i as { slug?: unknown }).slug === 'string',
  )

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
    <main className="ds-apps-page is-compact">
      <div className="ds-row-between">
        <button
          type="button"
          className="ds-btn ds-ghost-icon"
          aria-label="Back to apps"
          onClick={onBack}
        >
          <Glyph name="back" size={16} />
        </button>
        <div className="ds-row" style={{ gap: 4 }}>
          <button
            type="button"
            className="ds-btn ds-ghost-icon"
            aria-label="Refresh app"
            disabled={busy}
            onClick={onRefresh}
          >
            <Glyph name="refresh" size={14} />
          </button>
          {liveUrl ? (
            <button
              type="button"
              className="ds-btn ds-primary-pill ds-pill-sm"
              onClick={() => onOpenUrl(liveUrl)}
            >
              <span>Open</span>
              <Glyph name="external" size={12.5} />
            </button>
          ) : null}
        </div>
      </div>
      <div className="ds-row" style={{ gap: 12 }}>
        <AppGlyphTile name={app.name} slug={app.slug} size={40} />
        <h1 className="ds-modal-title">{app.name}</h1>
      </div>
      <div className="ds-row-list">
        {!deployments.length ? (
          <div style={{ fontSize: 13, color: 'var(--ds-ink-muted)', padding: '16px 4px' }}>
            No builds yet.
          </div>
        ) : (
          deployments.map((dep, idx) => (
            <div key={dep._id ?? `${dep.platform}-${idx}`} className="ds-app-row">
              <div className="ds-row" style={{ gap: 10 }}>
                <PlatformIcon platform={dep.platform} size={15} />
                <span style={{ fontSize: 14, fontWeight: 600, textTransform: 'capitalize' }}>
                  {dep.platform}
                </span>
                {dep.status === 'building' || dep.status === 'pending' ? (
                  <DisposablInlineLoader />
                ) : dep.status === 'error' || dep.status === 'failed' ? (
                  <span style={{ fontSize: 12, color: 'var(--ds-error)' }}>
                    {dep.errorMessage || 'Failed'}
                  </span>
                ) : null}
              </div>
              {dep.url ? (
                <button
                  type="button"
                  className="ds-btn ds-ghost-icon"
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
  renderFilterContainer?: (children: ReactNode) => ReactNode
  renderExtraFilter?: (props: {
    value: PlatformKey | 'all'
    options: ReadonlyArray<{ id: PlatformKey; label: string }>
    onChange: (next: PlatformKey | 'all') => void
  }) => ReactNode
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
  renderFilterContainer,
  renderExtraFilter,
  renderRowWrapper,
}: AppsListViewProps<T>) {
  const mcp = useMcpApp<AppsListViewItem[] | AppDetailPayload>()
  const [mcpApps, setMcpApps] = useState<AppsListViewItem[] | null>(null)
  const [mcpDetail, setMcpDetail] = useState<AppDetailPayload | null>(null)
  const [query, setQuery] = useState('')
  const [platformFilter, setPlatformFilter] = useState<PlatformKey | 'all'>('all')

  useEffect(() => {
    if (!mcp) return
    if (isAppsArray(mcp.data)) {
      setMcpApps(mcp.data)
      setMcpDetail(null)
    } else if (isDetailPayload(mcp.data)) {
      const detail = mcp.data
      setMcpDetail(detail)
      setMcpApps((prev) =>
        prev
          ? prev.map((item) =>
              item._id === detail.app._id
                ? { ...item, ...detail.app, deployments: detail.deployments }
                : item,
            )
          : prev,
      )
    }
  }, [mcp?.data])

  const apps = (appsProp ?? mcpApps ?? []) as readonly T[]
  const loading = appsProp !== undefined ? loadingProp : Boolean(mcp && !mcp.isConnected)
  const compact = compactProp ?? Boolean(mcp)
  const handleSelectApp =
    onSelectApp ??
    (mcp
      ? (app: T) => {
          void mcp.callTool('apps_get', { appId: app._id })
        }
      : undefined)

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
    () => EXTRA_PLATFORM_FILTERS.filter((f) => apps.some((a) => a.platforms.includes(f.id))),
    [apps],
  )

  if (mcp && mcpDetail) {
    return (
      <InlineAppDetail
        detail={mcpDetail}
        busy={mcp.busy}
        onBack={() => (mcpApps ? setMcpDetail(null) : void mcp.callTool('apps_list', {}))}
        onRefresh={() => void mcp.callTool('apps_get', { appId: mcpDetail.app._id })}
        onOpenUrl={mcp.openLink}
      />
    )
  }

  const filterChips = (
    <>
      {CORE_PLATFORM_FILTERS.map((f) => (
        <button
          key={f.id}
          type="button"
          className="ds-btn ds-filter-chip"
          aria-pressed={platformFilter === f.id}
          onClick={() => {
            onSelectionFeedback?.()
            setPlatformFilter(f.id)
          }}
        >
          {f.id !== 'all' ? <PlatformIcon platform={f.id} size={13.5} /> : null}
          <span>{f.label}</span>
        </button>
      ))}
      {availableExtraFilters.length > 0 && renderExtraFilter
        ? renderExtraFilter({
            value: platformFilter,
            options: availableExtraFilters,
            onChange: (next) => {
              onSelectionFeedback?.()
              setPlatformFilter(next)
            },
          })
        : availableExtraFilters.map((f) => (
            <button
              key={f.id}
              type="button"
              className="ds-btn ds-filter-chip"
              aria-pressed={platformFilter === f.id}
              onClick={() => {
                onSelectionFeedback?.()
                setPlatformFilter(f.id)
              }}
            >
              <PlatformIcon platform={f.id} size={13.5} />
              <span>{f.label}</span>
            </button>
          ))}
    </>
  )

  return (
    <main
      className={`ds-apps-grid-container ds-apps-page${compact ? ' is-compact' : ' ds-scroll-pad'}`}
    >
      {mcp?.error ? (
        <div role="alert" className="ds-modal-alert">
          {mcp.error}
        </div>
      ) : null}

      <div className="ds-row">
        <div className="ds-search-box">
          <Glyph name="search" size={15} color="var(--ds-ink-muted)" />
          {renderSearchInput ? (
            renderSearchInput({ value: query, onChange: setQuery })
          ) : (
            <input
              type="text"
              aria-label="Search apps"
              placeholder="Search apps…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="ds-search-input"
            />
          )}
          {query ? (
            <button
              type="button"
              className="ds-btn"
              aria-label="Clear search"
              onClick={() => setQuery('')}
              style={{ width: 24, height: 24, color: 'var(--ds-ink-muted)' }}
            >
              <Glyph name="close" size={14} />
            </button>
          ) : null}
        </div>
        {onCreateApp ? (
          <button
            type="button"
            className="ds-btn ds-primary-pill ds-apps-new-btn"
            aria-label="Create new app"
            onClick={onCreateApp}
          >
            <Glyph name="plus" size={17} />
          </button>
        ) : null}
      </div>

      {renderFilterContainer ? (
        <div role="group" aria-label="Filter by platform">
          {renderFilterContainer(filterChips)}
        </div>
      ) : (
        <div
          role="group"
          aria-label="Filter by platform"
          className="ds-row"
          style={{ gap: 6, overflowX: 'auto', paddingBottom: 2 }}
        >
          {filterChips}
        </div>
      )}

      {loading ? (
        <div className="ds-row-list" role="status" aria-label="Loading apps">
          {loadingSlot ? (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 36 }}>
              {loadingSlot}
            </div>
          ) : (
            [0, 1, 2].map((i) => (
              <div key={i} className="ds-app-row" style={{ pointerEvents: 'none' }}>
                <div className="ds-row" style={{ gap: 12 }}>
                  <div
                    className="ds-skeleton"
                    style={{ width: 38, height: 38, borderRadius: 11 }}
                  />
                  <div className="ds-col" style={{ gap: 6 }}>
                    <div className="ds-skeleton" style={{ width: 124, height: 13 }} />
                    <div className="ds-skeleton" style={{ width: 64, height: 10 }} />
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      ) : !filteredApps.length ? (
        <div className={`ds-apps-empty${compact ? ' is-compact' : ''}`}>
          <Glyph name="apps" size={24} color="var(--ds-ink-muted)" />
          <div style={{ fontSize: 15, fontWeight: 620, color: 'var(--ds-ink)' }}>
            {apps.length === 0 ? 'No apps yet' : 'No matching apps'}
          </div>
          {onCreateApp || onBuildInChat ? (
            <div className="ds-row">
              {onCreateApp ? (
                <button type="button" className="ds-btn ds-primary-pill" onClick={onCreateApp}>
                  <Glyph name="plus" size={14} />
                  <span>New app</span>
                </button>
              ) : null}
              {onBuildInChat ? (
                <button type="button" className="ds-btn ds-secondary-pill" onClick={onBuildInChat}>
                  <Glyph name="chat" size={14} />
                  <span>Chat</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="ds-row-list">
          {filteredApps.map((app) => {
            const issue = itemIssue(app.deployments)
            const selected = selectedSlug === app.slug
            const rowPlatforms = orderedAppPlatforms(app.platforms, app.deployments)
            const handlePlatPress = (plat: PlatformKey) => {
              onSelectionFeedback?.()
              if (onPlatformClick) {
                onPlatformClick(app, plat)
                return
              }
              const dep = app.deployments?.find((d) => d.platform === plat)
              const url = dep?.url ?? (plat === 'web' ? app.url : undefined)
              if (url && (onOpenUrl || mcp?.openLink)) {
                ;(onOpenUrl ?? mcp!.openLink)(url)
              } else {
                handleSelectApp?.(app)
              }
            }
            const rowNode = (
              <div
                key={app._id}
                className="ds-app-row"
                onClick={() => {
                  onSelectionFeedback?.()
                  handleSelectApp?.(app)
                }}
                style={
                  selected
                    ? {
                        padding: '12px 10px',
                        borderRadius: 12,
                        backgroundColor: 'var(--ds-selected)',
                      }
                    : { padding: '12px 6px' }
                }
              >
                <button
                  type="button"
                  className="ds-btn ds-app-row-main"
                  aria-label={`Open ${app.name} details`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onSelectionFeedback?.()
                    handleSelectApp?.(app)
                  }}
                >
                  {renderCover ? (
                    renderCover(app)
                  ) : (
                    <AppGlyphTile name={app.name} slug={app.slug} size={40} />
                  )}
                  <div className="ds-col" style={{ minWidth: 0, gap: 2 }}>
                    <span
                      className="ds-truncate"
                      style={{
                        fontSize: 15,
                        fontWeight: 640,
                        letterSpacing: '-0.015em',
                        color: 'var(--ds-ink)',
                      }}
                    >
                      {app.name}
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                      {formatRelativeTime(app.lastActivityAt ?? app._creationTime)}
                    </span>
                  </div>
                </button>

                <div className="ds-app-row-trailing">
                  <div
                    role="group"
                    aria-label={`${app.name} platforms`}
                    className="ds-app-row-platforms"
                  >
                    {rowPlatforms.map((plat) => {
                      const dep = app.deployments?.find((d) => d.platform === plat)
                      const platLabel = PLATFORM_DISPLAY_NAMES[plat] ?? plat
                      return (
                        <button
                          key={plat}
                          type="button"
                          className="ds-btn ds-app-plat-btn"
                          aria-label={`Install or open ${app.name} on ${platLabel}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            handlePlatPress(plat)
                          }}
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
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 20,
                      color: 'var(--ds-ink-muted)',
                      flexShrink: 0,
                    }}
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
