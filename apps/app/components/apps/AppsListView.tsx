import { useMcpApp } from '@disposabl/kit/client/mcp'
import { cn } from '@disposabl/kit/client/ui/utils'
import { platform as currentPlatform } from 'one'
import { Button } from 'one/ui'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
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
import { ActionBtn, AlertBox, IconBtn, MetaStack, SearchBox } from '../shared/Primitives'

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
type McpApp = Omit<
  AppsListViewItem,
  '_id' | '_creationTime' | 'githubOwner' | 'githubRepoName' | 'deployments' | 'lastActivityAt'
> & { appId: string; createdAt: number; github?: { owner: string; repoName: string } }
type McpSummary = { app: McpApp; deployments: AppsListDeploymentSummary[]; lastActivityAt?: number }
type Detail = { app: AppsListViewItem; deployments: AppsListDeploymentSummary[]; loaded?: boolean }

const ROW =
  'relative box-border flex min-h-14 w-full flex-row flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-ds-border text-start transition-colors duration-[140ms] ease-ds hover:bg-ds-hover motion-reduce:transition-none @[520px]:flex-nowrap'
const PLAT_BTN =
  'pointer-events-auto inline-flex h-11 w-11 min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-transparent bg-transparent text-ds-ink-secondary transition-colors hover:border-ds-border hover:bg-ds-hover hover:text-ds-ink active:opacity-80 sm:h-8 sm:w-8 sm:min-h-8 sm:min-w-8'
const ROW_HIT =
  'absolute inset-0 h-full w-full cursor-pointer border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const KBD =
  'hidden h-5 min-w-5 shrink-0 items-center justify-center rounded border border-ds-border bg-ds-surface-2 px-1 font-mono text-[11px] leading-none text-ds-ink-muted min-[720px]:inline-flex'
const SKEL = 'animate-pulse rounded-lg bg-ds-surface-2 motion-reduce:animate-none'

const isMcpApp = (v: unknown): v is McpApp =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as McpApp).appId === 'string' &&
  typeof (v as McpApp).slug === 'string' &&
  Array.isArray((v as McpApp).platforms)
const isMcpSummary = (v: unknown): v is McpSummary =>
  typeof v === 'object' &&
  v !== null &&
  'app' in v &&
  isMcpApp((v as McpSummary).app) &&
  Array.isArray((v as McpSummary).deployments)
const toViewItem = (
  { appId, createdAt, github, ...rest }: McpApp,
  deployments?: AppsListDeploymentSummary[],
  lastActivityAt?: number,
): AppsListViewItem => ({
  ...rest,
  _id: appId,
  _creationTime: createdAt,
  ...(github && { githubOwner: github.owner, githubRepoName: github.repoName }),
  ...(lastActivityAt !== undefined && { lastActivityAt }),
  ...(deployments && { deployments }),
})

function InlineAppDetail(p: {
  detail: Detail
  busy: boolean
  onBack: () => void
  onRefresh: () => void
  onOpenUrl: (u: string) => void
}) {
  const { app, deployments } = p.detail
  const liveUrl =
    deployments.find((d) => d.platform === 'web' && d.status === 'success' && d.url)?.url ?? app.url
  return (
    <main className="@container mx-auto box-border flex w-full max-w-full flex-col gap-3 p-3">
      <div className="flex items-center justify-between gap-2.5">
        <IconBtn icon="back" size={16} label="Back to apps" onClick={p.onBack} />
        <div className="flex items-center gap-1">
          <IconBtn icon="refresh" label="Refresh app" disabled={p.busy} onClick={p.onRefresh} />
          {liveUrl ? (
            <ActionBtn
              variant="default"
              compact
              endIcon="external"
              className="px-3 text-xs"
              onClick={() => p.onOpenUrl(liveUrl)}
            >
              Open
            </ActionBtn>
          ) : null}
        </div>
      </div>
      <div className="flex items-center gap-3">
        <AppGlyphTile name={app.name} slug={app.slug} iconUrl={app.iconUrl} size={40} />
        <h1 className="m-0 text-lg font-semibold text-ds-ink">{app.name}</h1>
      </div>
      <div className="flex w-full flex-col border-t border-ds-border">
        {p.detail.loaded === false ? (
          <div className="flex items-center gap-2 px-1 py-4">
            <DisposablInlineLoader />
            <span className="text-[13px] text-ds-ink-muted">Loading builds…</span>
          </div>
        ) : !deployments.length ? (
          <div className="px-1 py-4 text-[13px] text-ds-ink-muted">No builds yet.</div>
        ) : (
          deployments.map((d, i) => (
            <div key={d._id ?? `${d.platform}-${i}`} className={cn(ROW, 'px-2 py-3')}>
              <div className="flex items-center gap-2.5">
                <PlatformIcon platform={d.platform} size={15} />
                <span className="text-sm font-semibold capitalize text-ds-ink">{d.platform}</span>
                {d.status === 'building' || d.status === 'pending' ? (
                  <DisposablInlineLoader />
                ) : d.status === 'error' || d.status === 'failed' ? (
                  <span className="text-xs text-ds-error">{d.errorMessage || 'Failed'}</span>
                ) : null}
              </div>
              {d.url ? (
                <IconBtn
                  icon="external"
                  label={`Open ${d.platform}`}
                  onClick={() => p.onOpenUrl(d.url!)}
                />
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
  renderSearchInput?: (props: { value: string; onChange: (v: string) => void }) => ReactNode
  renderRowWrapper?: (app: T, row: ReactNode) => ReactNode
}

export function AppsListView<T extends AppsListViewItem>(p: AppsListViewProps<T>) {
  const mcp = useMcpApp<McpSummary[] | McpSummary | McpApp>()
  const [mcpApps, setMcpApps] = useState<AppsListViewItem[] | null>(null)
  const [mcpDetail, setMcpDetail] = useState<Detail | null>(null)
  const hydratedRef = useRef<string | null>(null)
  const [query, setQuery] = useState('')
  const [platFilter, setPlatFilter] = useState<PlatformKey | 'all'>('all')

  useEffect(() => {
    const d = mcp?.data
    if (!d) return
    if (Array.isArray(d) && d.every(isMcpSummary)) {
      hydratedRef.current = null
      setMcpApps(d.map((e) => toViewItem(e.app, e.deployments, e.lastActivityAt)))
      setMcpDetail(null)
    } else if (isMcpSummary(d)) {
      const app = toViewItem(d.app, d.deployments, d.lastActivityAt)
      hydratedRef.current = app.slug
      setMcpDetail({ app, deployments: d.deployments, loaded: true })
      setMcpApps((prev) =>
        prev ? prev.map((x) => (x._id === app._id ? { ...x, ...app } : x)) : prev,
      )
    } else if (isMcpApp(d)) {
      const app = toViewItem(d)
      const hydrate = hydratedRef.current !== app.slug
      setMcpDetail((prev) =>
        prev?.app._id === app._id && prev.loaded
          ? { app, deployments: prev.deployments, loaded: true }
          : { app, deployments: [], loaded: !hydrate },
      )
      if (hydrate) {
        hydratedRef.current = app.slug
        const done = () =>
          setMcpDetail((prev) => (prev?.app._id === app._id ? { ...prev, loaded: true } : prev))
        void mcp
          .callTool('apps_getBySlug', { slug: app.slug })
          .then((r) => !isMcpSummary(r) && done())
          .catch(done)
      }
    }
  }, [mcp?.data])

  const apps = (p.apps ?? mcpApps ?? []) as readonly T[]
  const loading = p.apps !== undefined ? Boolean(p.loading) : Boolean(mcp && !mcp.isConnected)
  const compact = p.compact ?? Boolean(mcp)
  const selectApp =
    p.onSelectApp ??
    (mcp ? (a: T) => void mcp.callTool('apps_getBySlug', { slug: a.slug }) : undefined)
  const isStore = currentPlatform === 'ios' || currentPlatform === 'android'

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return apps
      .filter(
        (a) =>
          (!q || a.name.toLowerCase().includes(q) || a.slug.toLowerCase().includes(q)) &&
          (platFilter === 'all' || a.platforms.includes(platFilter)),
      )
      .sort((a, b) => (b.lastActivityAt ?? b._creationTime) - (a.lastActivityAt ?? a._creationTime))
  }, [apps, platFilter, query])
  const extraFilters = useMemo(
    () => DEV_PLATFORM_OPTIONS.filter((f) => apps.some((a) => a.platforms.includes(f.key))),
    [apps],
  )

  if (mcp && mcpDetail)
    return (
      <InlineAppDetail
        detail={mcpDetail}
        busy={mcp.busy}
        onBack={() => (mcpApps ? setMcpDetail(null) : void mcp.callTool('apps_list', {}))}
        onRefresh={() => void mcp.callTool('apps_getBySlug', { slug: mcpDetail.app.slug })}
        onOpenUrl={mcp.openLink}
      />
    )

  return (
    <main
      className={cn(
        '@container mx-auto box-border flex w-full flex-col',
        compact
          ? 'max-w-full gap-3 p-3'
          : cn(
              'max-w-[780px] gap-4 p-4 md:pb-10',
              currentPlatform === 'android'
                ? 'pb-[calc(24px+env(safe-area-inset-bottom,0px))]'
                : 'pb-[calc(96px+env(safe-area-inset-bottom,0px))]',
            ),
      )}
    >
      {mcp?.error ? <AlertBox>{mcp.error}</AlertBox> : null}

      <div className="flex flex-wrap items-center gap-2">
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder="Search apps"
          ariaLabel="Search apps"
          iconSize={16}
          className="min-h-11 min-w-[140px] flex-[1_1_160px] border-ds-border-strong bg-ds-surface sm:min-h-9"
          inputCls="text-base text-ds-ink caret-ds-ink sm:text-[13px]"
          renderInput={p.renderSearchInput}
          trailing={
            currentPlatform === 'macos' || currentPlatform === 'web' ? (
              <kbd className={KBD} aria-hidden="true">
                ⌘K
              </kbd>
            ) : null
          }
        />
        <PlatformFilterDropdown
          value={platFilter}
          extraOptions={extraFilters}
          onChange={(n) => {
            p.onSelectionFeedback?.()
            setPlatFilter(n)
          }}
        />
        {p.onCreateApp ? (
          <ActionBtn
            variant="default"
            icon="plus"
            iconSize={16}
            className="min-w-11 px-3 sm:min-w-0"
            aria-label="Create new app"
            onClick={p.onCreateApp}
          />
        ) : null}
      </div>

      {loading ? (
        <div
          className="flex w-full flex-col border-t border-ds-border"
          role="status"
          aria-label="Loading apps"
        >
          {p.loadingSlot ? (
            <div className="flex justify-center p-9">{p.loadingSlot}</div>
          ) : (
            [0, 1, 2].map((i) => (
              <div key={i} className={cn(ROW, 'pointer-events-none px-2 py-3')}>
                <div className="flex items-center gap-3">
                  <div className={cn(SKEL, 'h-[38px] w-[38px] rounded-[11px]')} />
                  <div className="flex flex-col gap-1.5">
                    <div className={cn(SKEL, 'h-[13px] w-[124px]')} />
                    <div className={cn(SKEL, 'h-2.5 w-16')} />
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      ) : !filtered.length ? (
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
          {p.onCreateApp || p.onBuildInChat ? (
            <div className="flex items-center gap-2">
              {p.onCreateApp ? (
                <ActionBtn variant="default" icon="plus" className="px-4" onClick={p.onCreateApp}>
                  New app
                </ActionBtn>
              ) : null}
              {p.onBuildInChat ? (
                <ActionBtn
                  variant="secondary"
                  icon="chat"
                  className="px-3"
                  onClick={p.onBuildInChat}
                >
                  Chat
                </ActionBtn>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="flex w-full flex-col border-t border-ds-border">
          {filtered.map((app) => {
            const building = app.deployments?.some(
              (d) => d.status === 'building' || d.status === 'pending',
            )
            const selected = p.selectedSlug === app._id || p.selectedSlug === app.slug
            const rowPlats = orderedAppPlatforms(app.platforms, app.deployments).filter(
              (k) => !(isStore && k === 'macos'),
            )
            const onPlat = (plat: PlatformKey) => {
              p.onSelectionFeedback?.()
              if (p.onPlatformClick) return p.onPlatformClick(app, plat)
              const url =
                app.deployments?.find((d) => d.platform === plat)?.url ??
                (plat === 'web' ? app.url : undefined)
              if (url && (p.onOpenUrl || mcp?.openLink)) (p.onOpenUrl ?? mcp!.openLink)(url)
              else selectApp?.(app)
            }
            const rowNode = (
              <div
                key={app._id}
                className={cn(
                  ROW,
                  selected ? 'rounded-xl bg-ds-selected px-2.5 py-3' : 'px-1.5 py-3',
                )}
              >
                <Button
                  className={cn(ROW_HIT, selected && 'rounded-xl')}
                  aria-label={`Open ${app.name} details`}
                  onClick={() => {
                    p.onSelectionFeedback?.()
                    selectApp?.(app)
                  }}
                >
                  {currentPlatform === 'web' ? (
                    <span className="sr-only">Open {app.name} details</span>
                  ) : null}
                </Button>
                <div className="pointer-events-none relative z-[1] flex min-w-0 flex-[1_1_180px] items-center gap-3 text-start">
                  {p.renderCover ? (
                    p.renderCover(app)
                  ) : (
                    <AppGlyphTile name={app.name} slug={app.slug} iconUrl={app.iconUrl} size={40} />
                  )}
                  <MetaStack
                    title={
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 truncate text-[15px] font-medium text-ds-ink">
                          {app.name}
                        </span>
                        {app.access === 'read' ? (
                          <span className="inline-flex items-center rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-secondary-foreground">
                            Read only
                          </span>
                        ) : app.access === 'write' ? (
                          <span className="inline-flex items-center rounded-full bg-info/15 px-2 py-0.5 text-[11px] font-medium text-info">
                            Collaborator
                          </span>
                        ) : null}
                      </div>
                    }
                    sub={formatRelativeTime(app.lastActivityAt ?? app._creationTime)}
                    subCls="text-ds-ink-muted tabular-nums"
                  />
                </div>
                <div className="pointer-events-none relative z-[1] box-border flex flex-[0_0_100%] items-center justify-start gap-1 ps-[52px] @[520px]:flex-[0_1_auto] @[520px]:justify-end @[520px]:ps-0">
                  <div
                    role="group"
                    aria-label={`${app.name} platforms`}
                    className="flex flex-wrap items-center justify-start gap-1 @[520px]:justify-end"
                  >
                    {rowPlats.map((plat) => {
                      const platLabel = `${isStore ? 'Open' : 'Install or open'} ${app.name} on ${PLATFORM_DISPLAY_NAMES[plat] ?? plat}`
                      return (
                        <Button
                          key={plat}
                          className={PLAT_BTN}
                          aria-label={platLabel}
                          onClick={() => onPlat(plat)}
                        >
                          <PlatformStatusGlyph
                            platform={plat}
                            status={app.deployments?.find((d) => d.platform === plat)?.status}
                            size={22}
                          />
                          {currentPlatform === 'web' ? (
                            <span className="sr-only">{platLabel}</span>
                          ) : null}
                        </Button>
                      )
                    })}
                  </div>
                  {building && !rowPlats.length ? <DisposablInlineLoader /> : null}
                  <span
                    aria-hidden="true"
                    className="hidden w-5 shrink-0 items-center justify-center text-ds-ink-muted @[520px]:inline-flex"
                  >
                    <Glyph name="chevron-right" size={14} />
                  </span>
                </div>
              </div>
            )
            return p.renderRowWrapper ? p.renderRowWrapper(app, rowNode) : rowNode
          })}
        </div>
      )}
    </main>
  )
}
