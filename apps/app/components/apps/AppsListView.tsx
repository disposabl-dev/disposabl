import { useMcpApp } from '@disposabl/kit/client/mcp'
import type { ReactNode } from 'react'
import { useEffect, useMemo, useState } from 'react'
import {
  formatRelativeTime,
  type DeploymentStatus,
  type DeploymentType,
  type PlatformKey,
} from '../../lib/types'
import { DisposablInlineLoader } from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'

const PLATFORM_FILTERS: ReadonlyArray<{ id: PlatformKey | 'all'; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'web', label: 'Web' },
  { id: 'ios', label: 'iOS' },
  { id: 'android', label: 'Android' },
  { id: 'macos', label: 'Mac' },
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

function itemIssue(deployments?: AppsListDeploymentSummary[]): 'building' | 'error' | null {
  if (!deployments || deployments.length === 0) return null
  if (deployments.some((d) => d.status === 'error' || d.status === 'failed')) return 'error'
  if (deployments.some((d) => d.status === 'building' || d.status === 'pending')) return 'building'
  return null
}

const SQUIRCLE_PALETTES = [
  { bg: '#132038', fg: '#f8f5ef', accent: '#ff6b57' },
  { bg: '#163529', fg: '#ecfdf5', accent: '#34d399' },
  { bg: '#3b1d16', fg: '#fff5f2', accent: '#ff8a65' },
  { bg: '#1e2540', fg: '#eff6ff', accent: '#60a5fa' },
  { bg: '#2f2414', fg: '#fefce8', accent: '#fbbf24' },
  { bg: '#271a38', fg: '#faf5ff', accent: '#c084fc' },
] as const

function AppSquircle({ name, slug, size = 38 }: { name: string; slug: string; size?: number }) {
  let hash = 0
  for (let i = 0; i < slug.length; i++) hash = (hash * 31 + slug.charCodeAt(i)) >>> 0
  const p = SQUIRCLE_PALETTES[hash % SQUIRCLE_PALETTES.length]!
  const words = name.trim().split(/\s+/).filter(Boolean)
  const initials =
    words.length >= 2
      ? `${words[0]![0] ?? ''}${words[1]![0] ?? ''}`.toUpperCase()
      : (name.trim().slice(0, 2) || 'AP').toUpperCase()
  return (
    <div
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.27),
        backgroundColor: p.bg,
        backgroundImage: `linear-gradient(135deg, ${p.bg} 0%, ${p.bg} 56%, ${p.accent}55 100%)`,
        color: p.fg,
        border: '1px solid rgba(255, 255, 255, 0.14)',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        fontSize: Math.max(12, Math.round(size * 0.36)),
        fontWeight: 750,
        letterSpacing: '-0.03em',
      }}
    >
      {initials}
    </div>
  )
}

function DefaultAppCover({ app }: { app: AppsListViewItem }) {
  return <AppSquircle name={app.name} slug={app.slug} size={38} />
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
    <main
      style={{
        width: '100%',
        maxWidth: 740,
        marginInline: 'auto',
        padding: '12px 16px 24px',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <button
          type="button"
          className="ds-btn ds-ghost-icon"
          aria-label="Back to apps"
          onClick={onBack}
        >
          <Glyph name="back" size={16} />
        </button>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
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
              className="ds-btn ds-primary-pill"
              onClick={() => onOpenUrl(liveUrl)}
              style={{ minHeight: 30, padding: '0 11px', fontSize: 12.5 }}
            >
              <span>Open</span>
              <Glyph name="external" size={12.5} />
            </button>
          ) : null}
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <AppSquircle name={app.name} slug={app.slug} size={40} />
        <h1 style={{ margin: 0, fontSize: 18, fontWeight: 700, letterSpacing: '-0.02em' }}>
          {app.name}
        </h1>
      </div>

      <div className="ds-row-list">
        {deployments.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--ds-ink-muted)', padding: '16px 4px' }}>
            No builds yet.
          </div>
        ) : (
          deployments.map((dep, idx) => (
            <div key={dep._id ?? `${dep.platform}-${idx}`} className="ds-app-row">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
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
  selectedSlug,
  onSelectApp,
  onCreateApp,
  onBuildInChat,
  onSelectionFeedback,
  renderCover,
  renderSearchInput,
  renderFilterContainer,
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
      .filter((app) => {
        if (q && !app.name.toLowerCase().includes(q) && !app.slug.toLowerCase().includes(q)) {
          return false
        }
        if (platformFilter !== 'all' && !app.platforms.includes(platformFilter)) {
          return false
        }
        return true
      })
      .sort((a, b) => (b.lastActivityAt ?? b._creationTime) - (a.lastActivityAt ?? a._creationTime))
  }, [apps, platformFilter, query])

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

  return (
    <main
      className={compact ? 'ds-apps-grid-container' : 'ds-scroll-pad ds-apps-grid-container'}
      style={{
        width: '100%',
        maxWidth: 740,
        marginInline: 'auto',
        padding: compact ? '12px 14px 16px' : '18px 18px 32px',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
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

      {/* 1. Clean Search + New App */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div
          style={{
            flex: 1,
            minWidth: 0,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            minHeight: 40,
            padding: '0 12px',
            borderRadius: 12,
            backgroundColor: 'var(--ds-surface)',
            border: '1px solid var(--ds-border)',
          }}
        >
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

        {onCreateApp ? (
          <button
            type="button"
            className="ds-btn ds-primary-pill"
            aria-label="Create new app"
            onClick={onCreateApp}
            style={{
              width: 40,
              minWidth: 40,
              minHeight: 40,
              padding: 0,
              borderRadius: 12,
              flexShrink: 0,
            }}
          >
            <Glyph name="plus" size={17} />
          </button>
        ) : null}
      </div>

      {/* 2. Platform Filters — Single sleek horizontal strip with real Platform Logos */}
      {(() => {
        const chips = PLATFORM_FILTERS.map((f) => {
          const active = platformFilter === f.id
          return (
            <button
              key={f.id}
              type="button"
              className="ds-btn"
              aria-pressed={active}
              onClick={() => {
                onSelectionFeedback?.()
                setPlatformFilter(f.id)
              }}
              style={{
                minHeight: 30,
                padding: '0 10px',
                borderRadius: 999,
                gap: 6,
                flexShrink: 0,
                whiteSpace: 'nowrap',
                backgroundColor: active ? 'var(--ds-inverse)' : 'transparent',
                color: active ? 'var(--ds-inverse-ink)' : 'var(--ds-ink-secondary)',
                border: active ? '1px solid transparent' : '1px solid var(--ds-border)',
                fontSize: 12.5,
                fontWeight: active ? 620 : 530,
              }}
            >
              {f.id !== 'all' ? <PlatformIcon platform={f.id} size={13.5} /> : null}
              <span>{f.label}</span>
            </button>
          )
        })
        if (renderFilterContainer) {
          return (
            <div role="group" aria-label="Filter by platform">
              {renderFilterContainer(chips)}
            </div>
          )
        }
        return (
          <div
            role="group"
            aria-label="Filter by platform"
            style={{
              display: 'flex',
              flexDirection: 'row',
              flexWrap: 'nowrap',
              alignItems: 'center',
              gap: 6,
              overflowX: 'auto',
              paddingBottom: 2,
            }}
          >
            {chips}
          </div>
        )
      })()}

      {/* 3. Ultra-Clean Apps List (Tap any row -> App Details with easy links) */}
      {loading ? (
        <div className="ds-row-list" role="status" aria-label="Loading apps">
          {loadingSlot ? (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 36 }}>
              {loadingSlot}
            </div>
          ) : (
            [0, 1, 2].map((i) => (
              <div key={i} className="ds-app-row" style={{ pointerEvents: 'none' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div
                    className="ds-skeleton"
                    style={{ width: 38, height: 38, borderRadius: 11 }}
                  />
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div className="ds-skeleton" style={{ width: 124, height: 13 }} />
                    <div className="ds-skeleton" style={{ width: 64, height: 10 }} />
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      ) : filteredApps.length === 0 ? (
        <div
          style={{
            padding: compact ? '36px 16px' : '56px 20px',
            borderTop: '1px solid var(--ds-border)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            textAlign: 'center',
            gap: 12,
          }}
        >
          <Glyph name="apps" size={24} color="var(--ds-ink-muted)" />
          <div style={{ fontSize: 15, fontWeight: 620, color: 'var(--ds-ink)' }}>
            {apps.length === 0 ? 'No apps yet' : 'No matching apps'}
          </div>
          {onCreateApp || onBuildInChat ? (
            <div style={{ display: 'flex', gap: 8 }}>
              {onCreateApp ? (
                <button type="button" className="ds-btn ds-primary-pill" onClick={onCreateApp}>
                  <Glyph name="plus" size={14} />
                  <span>New App</span>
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
            return (
              <button
                key={app._id}
                type="button"
                className="ds-btn ds-app-row"
                aria-label={`Open ${app.name} details`}
                onClick={() => {
                  onSelectionFeedback?.()
                  handleSelectApp?.(app)
                }}
                style={{
                  padding: '11px 8px',
                  borderRadius: selected ? 10 : 0,
                  backgroundColor: selected ? 'var(--ds-selected)' : undefined,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                  {renderCover ? renderCover(app) : <DefaultAppCover app={app} />}
                  <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span
                      style={{
                        fontSize: 14.5,
                        fontWeight: 640,
                        letterSpacing: '-0.015em',
                        color: 'var(--ds-ink)',
                      }}
                    >
                      {app.name}
                    </span>
                    <span style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}>
                      {formatRelativeTime(app.lastActivityAt ?? app._creationTime)}
                    </span>
                  </div>
                </div>

                {/* Right side: ONLY show badge when loading/error; otherwise clean quiet chevron */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                  {issue === 'building' ? <DisposablInlineLoader /> : null}
                  {issue === 'error' ? (
                    <Glyph name="alert" size={14.5} color="var(--ds-error)" />
                  ) : null}
                  <Glyph name="chevron-right" size={15} color="var(--ds-ink-muted)" />
                </div>
              </button>
            )
          })}
        </div>
      )}
    </main>
  )
}
