import { useMcpApp } from '@disposabl/kit/client/mcp'
import type { ReactNode } from 'react'
import { useEffect, useMemo, useState } from 'react'
import {
  formatRelativeTime,
  type DeploymentStatus,
  type DeploymentType,
  type PlatformKey,
} from '../../lib/types'
import { Glyph, PlatformIcon, PlatformStatusGlyph } from '../design/Icons'

const CONSUMER_PLATFORMS: readonly PlatformKey[] = ['web', 'ios', 'android', 'macos']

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

type AppDetailPayload = {
  app: AppsListViewItem
  deployments: AppsListDeploymentSummary[]
}

function isDetailPayload(value: unknown): value is AppDetailPayload {
  return (
    typeof value === 'object' &&
    value !== null &&
    'app' in value &&
    typeof (value as { app?: unknown }).app === 'object' &&
    (value as { app?: unknown }).app !== null &&
    Array.isArray((value as { deployments?: unknown }).deployments)
  )
}

function isAppsArray(value: unknown): value is AppsListViewItem[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as { _id?: unknown })._id === 'string' &&
        typeof (item as { slug?: unknown }).slug === 'string',
    )
  )
}

function itemHealth(
  deployments?: AppsListDeploymentSummary[],
): 'live' | 'building' | 'error' | 'pending' {
  if (!deployments || deployments.length === 0) return 'pending'
  if (deployments.some((d) => d.status === 'error' || d.status === 'failed')) return 'error'
  if (deployments.some((d) => d.status === 'building' || d.status === 'pending')) return 'building'
  if (deployments.some((d) => d.status === 'success')) return 'live'
  return 'pending'
}

const CARD_ACCENTS = [
  'linear-gradient(135deg, #1b2724 0%, #2f4858 55%, #ff6b57 100%)',
  'linear-gradient(135deg, #101a32 0%, #1d4ed8 60%, #60a5fa 100%)',
  'linear-gradient(135deg, #14261c 0%, #146c43 60%, #34d399 100%)',
  'linear-gradient(135deg, #2a1810 0%, #9a4d04 58%, #fbbf24 100%)',
  'linear-gradient(135deg, #1e1b2e 0%, #4c1d95 58%, #f472b6 100%)',
] as const

function gradientForSlug(slug: string): string {
  let hash = 0
  for (let i = 0; i < slug.length; i++) hash = (hash * 31 + slug.charCodeAt(i)) >>> 0
  return CARD_ACCENTS[hash % CARD_ACCENTS.length]!
}

function statusPillStyle(status: DeploymentStatus) {
  switch (status) {
    case 'success':
      return { bg: 'var(--ds-emerald-soft)', fg: 'var(--ds-emerald)', label: 'Live' }
    case 'building':
    case 'pending':
      return {
        bg: 'var(--ds-amber-soft)',
        fg: 'var(--ds-amber)',
        label: status === 'building' ? 'Building' : 'Pending',
      }
    case 'error':
    case 'failed':
      return { bg: 'var(--ds-error-soft)', fg: 'var(--ds-error)', label: 'Error' }
    default:
      return { bg: 'var(--ds-neutral-soft)', fg: 'var(--ds-neutral)', label: status }
  }
}

function DefaultAppCover({ app }: { app: AppsListViewItem }) {
  const initial = app.name.trim().charAt(0).toUpperCase() || 'A'
  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: 88,
        background: gradientForSlug(app.slug),
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'space-between',
        padding: '12px 14px',
        boxSizing: 'border-box',
      }}
    >
      <div
        style={{
          width: 34,
          height: 34,
          borderRadius: 10,
          backgroundColor: 'rgba(255, 255, 255, 0.16)',
          border: '1px solid rgba(255, 255, 255, 0.25)',
          color: '#ffffff',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 16,
          fontWeight: 700,
          letterSpacing: '-0.02em',
        }}
      >
        {initial}
      </div>
      {app.githubOwner && app.githubRepoName ? (
        <span
          style={{
            fontSize: 11,
            fontWeight: 600,
            color: 'rgba(255, 255, 255, 0.88)',
            backgroundColor: 'rgba(0, 0, 0, 0.28)',
            padding: '3px 8px',
            borderRadius: 999,
            maxWidth: '72%',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {app.githubOwner}/{app.githubRepoName}
        </span>
      ) : null}
    </div>
  )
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
  const repoUrl =
    app.githubOwner && app.githubRepoName
      ? `https://github.com/${app.githubOwner}/${app.githubRepoName}`
      : null

  return (
    <main
      style={{
        width: '100%',
        maxWidth: 980,
        marginInline: 'auto',
        padding: '12px 14px 18px',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <button
          type="button"
          className="ds-btn ds-secondary-pill"
          onClick={onBack}
          style={{ minHeight: 36, fontSize: 13 }}
        >
          <Glyph name="back" size={14} />
          <span>All apps</span>
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="ds-btn ds-secondary-pill"
            disabled={busy}
            onClick={onRefresh}
            style={{ minHeight: 36, fontSize: 13 }}
          >
            <Glyph name="refresh" size={14} />
            <span>{busy ? 'Refreshing…' : 'Refresh'}</span>
          </button>
          {liveUrl ? (
            <button
              type="button"
              className="ds-btn ds-primary-pill"
              onClick={() => onOpenUrl(liveUrl)}
              style={{ minHeight: 36, fontSize: 13 }}
            >
              <Glyph name="external" size={14} />
              <span>Open live</span>
            </button>
          ) : null}
        </div>
      </div>

      <section
        style={{
          borderRadius: 20,
          backgroundColor: 'var(--ds-surface)',
          border: '1px solid var(--ds-border)',
          padding: '16px 18px',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <h1
              style={{
                margin: 0,
                fontSize: 20,
                fontWeight: 700,
                letterSpacing: '-0.02em',
                color: 'var(--ds-ink)',
              }}
            >
              {app.name}
            </h1>
            <span style={{ fontSize: 12.5, color: 'var(--ds-ink-muted)' }}>
              {liveUrl ? liveUrl.replace(/^https?:\/\//, '') : `${app.slug}.disposabl.xyz`}
            </span>
          </div>

          {repoUrl ? (
            <button
              type="button"
              className="ds-btn ds-secondary-pill"
              onClick={() => onOpenUrl(repoUrl)}
              style={{ minHeight: 34, fontSize: 12.5 }}
            >
              <Glyph name="github" size={14} />
              <span>
                {app.githubOwner}/{app.githubRepoName}
              </span>
            </button>
          ) : null}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div
            style={{
              fontSize: 12,
              fontWeight: 650,
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
              color: 'var(--ds-ink-muted)',
            }}
          >
            Production deployments
          </div>

          {deployments.length === 0 ? (
            <div style={{ fontSize: 13, color: 'var(--ds-ink-muted)', padding: '8px 0' }}>
              No deployments recorded yet.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {deployments.map((dep, idx) => {
                const pill = statusPillStyle(dep.status)
                const ts = dep.updatedAt ?? dep._creationTime
                return (
                  <div
                    key={dep._id ?? `${dep.platform}-${idx}`}
                    style={{
                      borderRadius: 14,
                      padding: '10px 12px',
                      backgroundColor: 'var(--ds-surface-2)',
                      border: '1px solid var(--ds-border)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <PlatformStatusGlyph
                        platform={dep.platform}
                        status={dep.status}
                        type={dep.type}
                        size={24}
                      />
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span
                            style={{
                              fontSize: 13.5,
                              fontWeight: 650,
                              color: 'var(--ds-ink)',
                              textTransform: 'capitalize',
                            }}
                          >
                            {dep.platform}
                          </span>
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 650,
                              padding: '2px 8px',
                              borderRadius: 999,
                              backgroundColor: pill.bg,
                              color: pill.fg,
                            }}
                          >
                            {pill.label}
                          </span>
                          {dep.type ? (
                            <span style={{ fontSize: 11, color: 'var(--ds-ink-muted)' }}>
                              {dep.type.toUpperCase()}
                            </span>
                          ) : null}
                        </div>
                        {dep.commitSha || ts ? (
                          <span style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}>
                            {[dep.commitSha?.slice(0, 7), ts ? formatRelativeTime(ts) : null]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        ) : null}
                        {dep.errorMessage ? (
                          <span style={{ fontSize: 11.5, color: 'var(--ds-error)' }}>
                            {dep.errorMessage}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div
                      style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}
                    >
                      {dep.artifacts?.map((artifact) =>
                        artifact.url ? (
                          <button
                            key={artifact.fileId}
                            type="button"
                            className="ds-btn ds-secondary-pill"
                            onClick={() => onOpenUrl(artifact.url!)}
                            style={{ minHeight: 32, fontSize: 12 }}
                          >
                            <Glyph name="download" size={13} />
                            <span>{artifact.name}</span>
                          </button>
                        ) : null,
                      )}
                      {!dep.artifacts?.length && dep.url ? (
                        <button
                          type="button"
                          className="ds-btn ds-secondary-pill"
                          onClick={() => onOpenUrl(dep.url!)}
                          style={{ minHeight: 32, fontSize: 12 }}
                        >
                          <Glyph name="external" size={13} />
                          <span>Open</span>
                        </button>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </section>
    </main>
  )
}

export type AppsListViewProps<T extends AppsListViewItem = AppsListViewItem> = {
  apps?: readonly T[]
  loading?: boolean
  loadingSlot?: ReactNode
  compact?: boolean
  onSelectApp?: (app: T) => void
  onOpenUrl?: (url: string) => void
  onCreateApp?: () => void
  onBuildInChat?: () => void
  onRefresh?: () => void
  refreshing?: boolean
  onSelectionFeedback?: () => void
  renderCover?: (app: T) => ReactNode
  renderSearchInput?: (props: { value: string; onChange: (value: string) => void }) => ReactNode
  renderFilterContainer?: (children: ReactNode) => ReactNode
}

export function AppsListView<T extends AppsListViewItem>({
  apps: appsProp,
  loading: loadingProp = false,
  loadingSlot,
  compact: compactProp,
  onSelectApp,
  onOpenUrl,
  onCreateApp,
  onBuildInChat,
  onRefresh,
  refreshing: refreshingProp = false,
  onSelectionFeedback,
  renderCover,
  renderSearchInput,
  renderFilterContainer,
}: AppsListViewProps<T>) {
  const mcp = useMcpApp<AppsListViewItem[] | AppDetailPayload>()
  const [mcpApps, setMcpApps] = useState<AppsListViewItem[] | null>(null)
  const [mcpDetail, setMcpDetail] = useState<AppDetailPayload | null>(null)
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'live' | 'building' | 'error'>('all')
  const [platformFilter, setPlatformFilter] = useState<PlatformKey | 'all'>('all')
  const [sortBy, setSortBy] = useState<'updated' | 'created'>('updated')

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
  const refreshing = refreshingProp || Boolean(mcp?.busy)
  const handleOpenUrl = onOpenUrl ?? mcp?.openLink
  const handleRefresh = onRefresh ?? (mcp ? () => void mcp.callTool('apps_list', {}) : undefined)
  const handleSelectApp =
    onSelectApp ??
    (mcp
      ? (app: T) => {
          void mcp.callTool('apps_get', { appId: app._id })
        }
      : undefined)

  const hasDeployments = useMemo(() => apps.some((a) => (a.deployments?.length ?? 0) > 0), [apps])

  const filteredApps = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = apps.filter((app) => {
      if (q && !app.name.toLowerCase().includes(q) && !app.slug.toLowerCase().includes(q)) {
        return false
      }
      if (
        hasDeployments &&
        statusFilter !== 'all' &&
        itemHealth(app.deployments) !== statusFilter
      ) {
        return false
      }
      if (platformFilter !== 'all' && !app.platforms.includes(platformFilter)) {
        return false
      }
      return true
    })
    return [...list].sort((a, b) =>
      sortBy === 'updated'
        ? (b.lastActivityAt ?? b._creationTime) - (a.lastActivityAt ?? a._creationTime)
        : b._creationTime - a._creationTime,
    )
  }, [apps, hasDeployments, platformFilter, query, sortBy, statusFilter])

  if (mcp && mcpDetail) {
    return (
      <InlineAppDetail
        detail={mcpDetail}
        busy={mcp.busy}
        onBack={() => {
          if (mcpApps) setMcpDetail(null)
          else void mcp.callTool('apps_list', {})
        }}
        onRefresh={() => void mcp.callTool('apps_get', { appId: mcpDetail.app._id })}
        onOpenUrl={mcp.openLink}
      />
    )
  }

  const filterChips = (
    <>
      {hasDeployments ? (
        <>
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'live', label: 'Live' },
              { id: 'building', label: 'Building' },
              { id: 'error', label: 'Error' },
            ] as const
          ).map((s) => {
            const active = statusFilter === s.id
            return (
              <button
                key={s.id}
                type="button"
                className="ds-btn"
                aria-pressed={active}
                onClick={() => {
                  onSelectionFeedback?.()
                  setStatusFilter(s.id)
                }}
                style={{
                  minHeight: 34,
                  padding: '0 13px',
                  borderRadius: 999,
                  backgroundColor: active ? 'var(--ds-inverse)' : 'var(--ds-surface)',
                  color: active ? 'var(--ds-inverse-ink)' : 'var(--ds-ink-secondary)',
                  border: active ? '1px solid transparent' : '1px solid var(--ds-border)',
                  fontSize: 12.5,
                  fontWeight: 600,
                }}
              >
                {s.label}
              </button>
            )
          })}

          <span
            style={{ width: 1, height: 18, backgroundColor: 'var(--ds-border)', marginInline: 2 }}
          />
        </>
      ) : null}

      {CONSUMER_PLATFORMS.map((p) => {
        const active = platformFilter === p
        return (
          <button
            key={p}
            type="button"
            className="ds-btn"
            aria-label={`Filter by ${p}`}
            aria-pressed={active}
            onClick={() => {
              onSelectionFeedback?.()
              setPlatformFilter((curr) => (curr === p ? 'all' : p))
            }}
            style={{
              minWidth: 36,
              minHeight: 34,
              padding: '0 10px',
              borderRadius: 999,
              backgroundColor: active ? 'var(--ds-selected)' : 'transparent',
              border: active ? '1px solid var(--ds-border-strong)' : '1px solid transparent',
            }}
          >
            <PlatformIcon platform={p} size={16} />
          </button>
        )
      })}
    </>
  )

  return (
    <main
      className={compact ? 'ds-apps-grid-container' : 'ds-scroll-pad ds-apps-grid-container'}
      style={{
        width: '100%',
        maxWidth: 980,
        marginInline: 'auto',
        padding: compact ? '12px 14px 16px' : '16px 18px 104px',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: compact ? 12 : 16,
      }}
    >
      {mcp?.error ? (
        <div
          role="alert"
          style={{
            padding: '10px 14px',
            borderRadius: 12,
            backgroundColor: 'var(--ds-error-soft)',
            color: 'var(--ds-error)',
            fontSize: 13,
          }}
        >
          {mcp.error}
        </div>
      ) : null}

      {/* Search + Sort + Primary Action Controls */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div
          style={{
            flex: 1,
            minWidth: 180,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            minHeight: compact ? 38 : 42,
            padding: '0 14px',
            borderRadius: 999,
            backgroundColor: 'var(--ds-surface)',
            border: '1px solid var(--ds-border)',
          }}
        >
          <Glyph name="search" size={16} color="var(--ds-ink-muted)" />
          {renderSearchInput ? (
            renderSearchInput({ value: query, onChange: setQuery })
          ) : (
            <input
              type="text"
              aria-label="Search apps"
              placeholder="Search apps…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              style={{
                flex: 1,
                border: 0,
                outline: 'none',
                backgroundColor: 'transparent',
                color: 'var(--ds-ink)',
                fontSize: 14,
                fontFamily: 'var(--app-font)',
                minWidth: 0,
              }}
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

        <button
          type="button"
          className="ds-btn ds-secondary-pill"
          aria-label={`Sort by ${sortBy === 'updated' ? 'created' : 'updated'}`}
          onClick={() => {
            onSelectionFeedback?.()
            setSortBy((s) => (s === 'updated' ? 'created' : 'updated'))
          }}
          style={{ minHeight: compact ? 38 : 42, fontSize: 13 }}
        >
          <Glyph name="clock" size={14} />
          <span>{sortBy === 'updated' ? 'Updated' : 'Created'}</span>
        </button>

        {handleRefresh ? (
          <button
            type="button"
            className="ds-btn ds-secondary-pill"
            aria-label="Refresh apps"
            disabled={refreshing}
            onClick={handleRefresh}
            style={{ minHeight: compact ? 38 : 42, fontSize: 13 }}
          >
            <Glyph name="refresh" size={14} />
            <span>{refreshing ? 'Refreshing…' : 'Refresh'}</span>
          </button>
        ) : null}

        {onCreateApp ? (
          <button
            type="button"
            className="ds-btn ds-primary-pill"
            aria-label="Create new app"
            onClick={onCreateApp}
            style={{ minHeight: compact ? 38 : 42 }}
          >
            <Glyph name="plus" size={16} />
            <span>New</span>
          </button>
        ) : null}
      </div>

      {/* Status + Platform Filter Chips */}
      {renderFilterContainer ? (
        renderFilterContainer(filterChips)
      ) : (
        <div
          style={{
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            overflowX: 'auto',
            paddingBottom: 2,
          }}
        >
          {filterChips}
        </div>
      )}

      {/* Loading / Empty / Apps Grid */}
      {loading ? (
        <div
          style={{
            display: 'flex',
            justifyContent: 'center',
            padding: compact ? 28 : 48,
            color: 'var(--ds-ink-muted)',
            fontSize: 14,
          }}
        >
          {loadingSlot ?? <span>Loading apps…</span>}
        </div>
      ) : filteredApps.length === 0 ? (
        <div
          style={{
            padding: compact ? '32px 16px' : '48px 20px',
            borderRadius: 24,
            backgroundColor: 'var(--ds-surface)',
            border: '1px solid var(--ds-border)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            textAlign: 'center',
            gap: 12,
          }}
        >
          <Glyph name="apps" size={28} color="var(--ds-ink-muted)" />
          <div style={{ fontSize: 16, fontWeight: 650 }}>
            {apps.length === 0 ? 'No apps yet' : 'No matching apps'}
          </div>
          {onCreateApp || onBuildInChat ? (
            <div style={{ display: 'flex', gap: 8 }}>
              {onCreateApp ? (
                <button type="button" className="ds-btn ds-primary-pill" onClick={onCreateApp}>
                  <Glyph name="plus" size={15} />
                  <span>Create App</span>
                </button>
              ) : null}
              {onBuildInChat ? (
                <button type="button" className="ds-btn ds-secondary-pill" onClick={onBuildInChat}>
                  <Glyph name="chat" size={15} />
                  <span>Build in Chat</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="ds-apps-grid">
          {filteredApps.map((app) => {
            const webDep = app.deployments?.find((d) => d.platform === 'web' && d.url)
            const liveUrl = webDep?.url ?? app.url
            const hostLabel = liveUrl
              ? liveUrl.replace(/^https?:\/\//, '')
              : `${app.slug}.disposabl.xyz`
            const timestamp = app.lastActivityAt ?? app._creationTime
            return (
              <article
                key={app._id}
                style={{
                  borderRadius: 22,
                  backgroundColor: 'var(--ds-surface)',
                  border: '1px solid var(--ds-border)',
                  overflow: 'hidden',
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                <button
                  type="button"
                  className="ds-btn"
                  aria-label={`Open ${app.name} details`}
                  onClick={() => {
                    onSelectionFeedback?.()
                    handleSelectApp?.(app)
                  }}
                  style={{
                    width: '100%',
                    flexDirection: 'column',
                    alignItems: 'stretch',
                    textAlign: 'left',
                    padding: 0,
                  }}
                >
                  {renderCover ? renderCover(app) : <DefaultAppCover app={app} />}

                  <div
                    style={{
                      padding: '14px 16px 8px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'baseline',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 16,
                          fontWeight: 700,
                          letterSpacing: '-0.02em',
                          color: 'var(--ds-ink)',
                        }}
                      >
                        {app.name}
                      </span>
                      <span
                        style={{
                          fontSize: 11.5,
                          color: 'var(--ds-ink-muted)',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {formatRelativeTime(timestamp)}
                      </span>
                    </div>
                    <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>{hostLabel}</span>
                  </div>
                </button>

                {/* Bottom Bar: Native Platform Logos + Quick External Link */}
                <div
                  style={{
                    padding: '8px 16px 14px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    {CONSUMER_PLATFORMS.filter((p) => app.platforms.includes(p)).map((p) => {
                      const dep = app.deployments?.find((d) => d.platform === p)
                      return (
                        <PlatformStatusGlyph
                          key={p}
                          platform={p}
                          status={dep?.status}
                          type={dep?.type}
                          size={24}
                        />
                      )
                    })}
                  </div>

                  {liveUrl && handleOpenUrl ? (
                    <button
                      type="button"
                      className="ds-btn ds-icon-circle-sm"
                      aria-label={`Open ${app.name} live site`}
                      onClick={() => handleOpenUrl(liveUrl)}
                    >
                      <Glyph name="external" size={14} />
                    </button>
                  ) : null}
                </div>
              </article>
            )
          })}
        </div>
      )}
    </main>
  )
}
