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
        <AppGlyphTile name={app.name} slug={app.slug} iconUrl={app.iconUrl} size={40} />
        <h1 className="ds-modal-title">{app.name}</h1>
      </div>
      <div className="ds-row-list">
        {detail.deploymentsLoaded === false ? (
          <div className="ds-row" style={{ gap: 8, padding: '16px 4px' }}>
            <DisposablInlineLoader />
            <span style={{ fontSize: 13, color: 'var(--ds-ink-muted)' }}>Loading builds…</span>
          </div>
        ) : !deployments.length ? (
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
        void mcp
          .callTool('apps_getBySlug', { slug: app.slug })
          .then((res) => {
            if (!isV2Summary(res)) {
              setMcpDetail((prev) =>
                prev?.app._id === app._id ? { ...prev, deploymentsLoaded: true } : prev,
              )
            }
          })
          .catch(() => {
            setMcpDetail((prev) =>
              prev?.app._id === app._id ? { ...prev, deploymentsLoaded: true } : prev,
            )
          })
      }
    }
  }, [mcp?.data])

  const apps = (appsProp ?? mcpApps ?? []) as readonly T[]
  const loading = appsProp !== undefined ? loadingProp : Boolean(mcp && !mcp.isConnected)
  const compact = compactProp ?? Boolean(mcp)
  const handleSelectApp =
    onSelectApp ??
    (mcp
      ? (app: T) => {
          void mcp.callTool('apps_getBySlug', { slug: app.slug })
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
      className={`ds-apps-grid-container ds-apps-page${compact ? ' is-compact' : ` ds-scroll-pad${currentPlatform === 'android' ? ' is-android' : ''}`}`}
    >
      {mcp?.error ? (
        <div role="alert" className="ds-modal-alert">
          {mcp.error}
        </div>
      ) : null}

      <div className="ds-row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <div className="ds-search-box">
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
              className="ds-search-input"
            />
          )}
          {query ? (
            <button
              type="button"
              className="ds-btn"
              aria-label="Clear search"
              onClick={() => setQuery('')}
              style={{ width: 28, height: 28, color: 'var(--ds-ink-muted)' }}
            >
              <Glyph name="close" size={14} />
            </button>
          ) : currentPlatform === 'macos' || currentPlatform === 'web' ? (
            <kbd className="ds-kbd ds-search-kbd" aria-hidden="true">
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
            className="ds-btn ds-primary-pill ds-apps-new-btn"
            aria-label="Create new app"
            onClick={onCreateApp}
          >
            <Glyph name="plus" size={16} />
          </button>
        ) : null}
      </div>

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
            const selected = selectedSlug === app._id || selectedSlug === app.slug
            const isStoreMobile = currentPlatform === 'ios' || currentPlatform === 'android'
            const rowPlatforms = orderedAppPlatforms(app.platforms, app.deployments).filter(
              (plat) => !(isStoreMobile && plat === 'macos'),
            )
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
            const handleOpenApp = () => {
              onSelectionFeedback?.()
              handleSelectApp?.(app)
            }
            const rowNode = (
              <div
                key={app._id}
                className="ds-app-row"
                style={
                  selected
                    ? {
                        position: 'relative',
                        padding: '12px 10px',
                        borderRadius: 12,
                        backgroundColor: 'var(--ds-selected)',
                      }
                    : { position: 'relative', padding: '12px 6px' }
                }
              >
                <button
                  type="button"
                  className="ds-btn ds-app-row-main"
                  aria-label={`Open ${app.name} details`}
                  onClick={handleOpenApp}
                  style={{
                    position: 'absolute',
                    inset: 0,
                    width: '100%',
                    height: '100%',
                    borderRadius: selected ? 12 : 0,
                  }}
                />
                <div
                  className="ds-app-row-main"
                  style={{ position: 'relative', zIndex: 1, pointerEvents: 'none' }}
                >
                  {renderCover ? (
                    renderCover(app)
                  ) : (
                    <AppGlyphTile name={app.name} slug={app.slug} iconUrl={app.iconUrl} size={40} />
                  )}
                  <div className="ds-col" style={{ minWidth: 0, gap: 2 }}>
                    <div className="ds-row" style={{ gap: 8, minWidth: 0 }}>
                      <span
                        className="ds-truncate"
                        style={{
                          fontSize: 15,
                          fontWeight: 500,
                          color: 'var(--ds-ink)',
                        }}
                      >
                        {app.name}
                      </span>
                      {app.access === 'read' ? (
                        <span className="ds-access-badge">Read only</span>
                      ) : app.access === 'write' ? (
                        <span className="ds-access-badge is-write">Collaborator</span>
                      ) : null}
                    </div>
                    <span
                      className="ds-tabular"
                      style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}
                    >
                      {formatRelativeTime(app.lastActivityAt ?? app._creationTime)}
                    </span>
                  </div>
                </div>

                <div
                  className="ds-app-row-trailing"
                  style={{ position: 'relative', zIndex: 1, pointerEvents: 'none' }}
                >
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
                          style={{ pointerEvents: 'auto' }}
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
                  <span aria-hidden="true" className="ds-app-row-chevron">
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
