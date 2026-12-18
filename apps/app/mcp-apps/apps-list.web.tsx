import {
  mountMcpApp,
  parseToolResult,
  useApp,
  useHostStyles,
} from '@disposabl/kit/client/mcp-app'
import { useCallback, useState } from 'react'
import './mcp-theme.css'
import { AppsListView, type AppsListViewItem } from '../components/apps/AppsListView'
import { Glyph, PlatformStatusGlyph } from '../components/design/Icons'
import {
  formatRelativeTime,
  type DeploymentStatus,
  type DeploymentType,
  type PlatformKey,
} from '../lib/types'

type McpPresentedDeployment = {
  _id: string
  _creationTime: number
  platform: PlatformKey
  environment: 'preview' | 'production'
  status: DeploymentStatus
  type: DeploymentType
  commitSha: string
  url?: string
  errorMessage?: string
  updatedAt?: number
  artifacts?: Array<{ fileId: string; name: string; url?: string }>
}

type McpPresentedApp = AppsListViewItem & {
  convexSiteUrl?: string
  githubOwner: string
  githubRepoName: string
}

type McpGetAppPayload = {
  app: McpPresentedApp
  deployments: McpPresentedDeployment[]
}

function isGetAppPayload(value: unknown): value is McpGetAppPayload {
  return (
    typeof value === 'object' &&
    value !== null &&
    'app' in value &&
    typeof (value as { app?: unknown }).app === 'object' &&
    (value as { app?: unknown }).app !== null &&
    Array.isArray((value as { deployments?: unknown }).deployments)
  )
}

function isAppsListPayload(value: unknown): value is McpPresentedApp[] {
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

function statusPillStyle(status: DeploymentStatus) {
  switch (status) {
    case 'success':
      return { bg: 'var(--ds-emerald-soft)', fg: 'var(--ds-emerald)', label: 'Live' }
    case 'building':
    case 'pending':
      return { bg: 'var(--ds-amber-soft)', fg: 'var(--ds-amber)', label: status === 'building' ? 'Building' : 'Pending' }
    case 'error':
    case 'failed':
      return { bg: 'var(--ds-error-soft)', fg: 'var(--ds-error)', label: 'Error' }
    default:
      return { bg: 'var(--ds-neutral-soft)', fg: 'var(--ds-neutral)', label: status }
  }
}

function McpAppDetailCard({
  detail,
  loading,
  onBack,
  onRefresh,
  onOpenUrl,
}: {
  detail: McpGetAppPayload
  loading: boolean
  onBack: () => void
  onRefresh: () => void
  onOpenUrl: (url: string) => void
}) {
  const { app, deployments } = detail
  const liveUrl =
    deployments.find((d) => d.platform === 'web' && d.status === 'success' && d.url)?.url ?? app.url
  const repoUrl = `https://github.com/${app.githubOwner}/${app.githubRepoName}`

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
            disabled={loading}
            onClick={onRefresh}
            style={{ minHeight: 36, fontSize: 13 }}
          >
            <Glyph name="refresh" size={14} />
            <span>{loading ? 'Refreshing…' : 'Refresh'}</span>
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
              {deployments.map((dep) => {
                const pill = statusPillStyle(dep.status)
                const ts = dep.updatedAt ?? dep._creationTime
                return (
                  <div
                    key={dep._id}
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
                          <span style={{ fontSize: 11, color: 'var(--ds-ink-muted)' }}>
                            {dep.type.toUpperCase()}
                          </span>
                        </div>
                        <span
                          style={{
                            fontSize: 11.5,
                            color: 'var(--ds-ink-muted)',
                            fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                          }}
                        >
                          {dep.commitSha.slice(0, 7)} · {formatRelativeTime(ts)}
                        </span>
                        {dep.errorMessage ? (
                          <span style={{ fontSize: 11.5, color: 'var(--ds-error)' }}>
                            {dep.errorMessage}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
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

function DisposablAppsMcpWidget() {
  const [apps, setApps] = useState<McpPresentedApp[] | null>(null)
  const [selectedDetail, setSelectedDetail] = useState<McpGetAppPayload | null>(null)
  const [busy, setBusy] = useState(false)
  const [statusError, setStatusError] = useState<string | null>(null)

  const applyToolResult = useCallback((rawResult: Parameters<typeof parseToolResult>[0]) => {
    setStatusError(null)
    if (rawResult?.isError) {
      const msg = rawResult.content?.find((b) => b.type === 'text')?.text
      setStatusError(msg || 'Tool call failed.')
      return
    }
    const parsed = parseToolResult<unknown>(rawResult)
    if (isAppsListPayload(parsed)) {
      setApps(parsed)
      setSelectedDetail(null)
    } else if (isGetAppPayload(parsed)) {
      setSelectedDetail(parsed)
      setApps((prev) => {
        if (!prev) return prev
        return prev.map((item) =>
          item._id === parsed.app._id
            ? { ...item, ...parsed.app, deployments: parsed.deployments }
            : item,
        )
      })
    } else if (parsed === null) {
      setStatusError('App not found.')
    }
  }, [])

  const { app, isConnected, error } = useApp({
    appInfo: { name: 'Disposabl Apps', version: '0.1.0' },
    capabilities: {},
    onAppCreated: (instance) => {
      instance.ontoolresult = (result) => {
        applyToolResult(result)
      }
    },
  })

  useHostStyles(app, app?.getHostContext())

  const handleOpenUrl = useCallback(
    (url: string) => {
      if (app) {
        void app.openLink({ url }).catch(() => {
          window.open(url, '_blank', 'noopener,noreferrer')
        })
      } else {
        window.open(url, '_blank', 'noopener,noreferrer')
      }
    },
    [app],
  )

  const handleLoadList = useCallback(async () => {
    if (!app) return
    setBusy(true)
    setStatusError(null)
    try {
      const result = await app.callServerTool({ name: 'apps_list', arguments: {} })
      applyToolResult(result)
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Failed to load apps.')
    } finally {
      setBusy(false)
    }
  }, [app, applyToolResult])

  const handleSelectApp = useCallback(
    async (item: McpPresentedApp) => {
      if (!app) return
      setBusy(true)
      setStatusError(null)
      try {
        const result = await app.callServerTool({
          name: 'apps_get',
          arguments: { appId: item._id },
        })
        applyToolResult(result)
      } catch (err) {
        setStatusError(err instanceof Error ? err.message : 'Failed to load app details.')
      } finally {
        setBusy(false)
      }
    },
    [app, applyToolResult],
  )

  if (error) {
    return (
      <div style={{ padding: 16, fontSize: 13, color: 'var(--ds-error)' }}>
        Unable to connect to MCP host: {error.message}
      </div>
    )
  }

  return (
    <div style={{ backgroundColor: 'var(--ds-bg)', color: 'var(--ds-ink)', minHeight: '100%' }}>
      {statusError ? (
        <div
          role="alert"
          style={{
            margin: '12px 14px 0',
            padding: '10px 14px',
            borderRadius: 12,
            backgroundColor: 'var(--ds-error-soft)',
            color: 'var(--ds-error)',
            fontSize: 13,
          }}
        >
          {statusError}
        </div>
      ) : null}

      {selectedDetail ? (
        <McpAppDetailCard
          detail={selectedDetail}
          loading={busy}
          onBack={() => {
            if (apps) {
              setSelectedDetail(null)
            } else {
              void handleLoadList()
            }
          }}
          onRefresh={() => void handleSelectApp(selectedDetail.app)}
          onOpenUrl={handleOpenUrl}
        />
      ) : (
        <AppsListView
          apps={apps ?? []}
          loading={!isConnected || (apps === null && busy)}
          loadingSlot={
            <span>{!isConnected ? 'Connecting to MCP host…' : 'Loading your Disposabl apps…'}</span>
          }
          compact
          onSelectApp={(item) => void handleSelectApp(item)}
          onOpenUrl={handleOpenUrl}
          onRefresh={isConnected ? () => void handleLoadList() : undefined}
          refreshing={busy}
        />
      )}
    </div>
  )
}

mountMcpApp(<DisposablAppsMcpWidget />)
