import { platform } from 'one'
import { MediaViewer } from 'one/ui'
import { lazy, Suspense, useMemo, useState, type ReactNode } from 'react'
import {
  devSurfaceCommand,
  PLATFORM_DISPLAY_NAMES,
  resolveStoreUrl,
} from '../../lib/appDistribution'
import { hapticNotification, hapticSelection, openExternalUrl } from '../../lib/native'
import {
  formatRelativeTime,
  humanizePreviewSlug,
  type AppDeployment,
  type AppItem,
  type AppPreviewItem,
  type PlatformKey,
} from '../../lib/types'
import { appShareUrl as buildAppShareUrl } from '../../lib/urlSync'
import { cn } from '../../lib/utils'
import { AppGlyphTile } from '../design/Brand'
import { Glyph, PlatformIcon, PreviewStatusIcon } from '../design/Icons'
import { DomainsSummaryRow } from '../domains/DomainsSummaryRow'
import { ActionBtn, ChipGroup, DeleteAppDialog, IconBtn, useCopyToast } from '../shared/SettingRow'
import { useWorkspace } from '../shell/WorkspaceContext'
import { Badge } from '../ui/badge'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuItemIcon,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import { LivePreview } from './LivePreview'
import { PlatformStatusChip } from './PlatformStatusChip'
import { ProofVideo } from './ProofVideo'

const QrShareModal = lazy(() =>
  import('./InstallModals').then((m) => ({ default: m.QrShareModal })),
)
const IS_STORE = platform === 'ios' || platform === 'android'
const IS_MAC = platform === 'macos'
const RELEASE_PLATS: readonly PlatformKey[] = ['web', 'ios', 'android', 'macos']
const DEV_PLATS: ReadonlyArray<readonly [PlatformKey, string]> = [
  ['mcp', 'MCP'],
  ['api', 'API'],
  ['cli', 'CLI'],
  ['sdk', 'SDK'],
  ['claude-plugin', 'Claude'],
  ['codex-plugin', 'Codex'],
]
const TRIG =
  'inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'

const depStatus = (deps: AppDeployment[], archived?: boolean, pending?: boolean) =>
  deps.some((d) => d.status === 'error' || d.status === 'failed')
    ? 'error'
    : pending || deps.some((d) => d.status === 'building' || d.status === 'pending')
      ? 'pending'
      : archived
        ? 'archived'
        : 'published'

function AppActionsMenu(p: {
  app: AppItem
  showShare: boolean
  canNearby: boolean
  hasDev: boolean
  devOpen: boolean
  triggerCls: string
  onQr: () => void
  onToggleDev: () => void
  onDelete: () => void
}) {
  const ws = useWorkspace()
  const copy = useCopyToast()
  const dep = (k: PlatformKey) => p.app.deployments.find((d) => d.platform === k)
  const items: ReadonlyArray<
    readonly [
      string,
      (
        | 'person.2'
        | 'gearshape'
        | 'globe'
        | 'iphone.and.arrow.forward'
        | 'doc.on.doc'
        | 'qrcode'
        | 'terminal'
      ),
      ReactNode,
      () => void,
    ]
  > = [
    ...(p.showShare
      ? [
          [
            'Share & visibility',
            'person.2',
            <Glyph name="share" size={14} />,
            () => {
              hapticSelection()
              ws.openShareSheet({ app: p.app })
            },
          ] as const,
        ]
      : []),
    [
      'App settings',
      'gearshape',
      <Glyph name="settings" size={14} />,
      () => {
        hapticSelection()
        ws.openAppSettingsSheet({ app: p.app })
      },
    ],
    [
      'Custom domains',
      'globe',
      <Glyph name="globe" size={14} />,
      () => {
        hapticSelection()
        ws.openDomainsSheet({ app: p.app })
      },
    ],
    ...(p.canNearby
      ? [
          [
            'Install nearby',
            'iphone.and.arrow.forward',
            <Glyph name="device-install" size={14} />,
            () => {
              hapticSelection()
              ws.openNearbySheet({
                app: p.app,
                iosUrl: dep('ios')?.url,
                androidUrl: dep('android')?.url,
                platform: p.app.platforms.includes('ios') ? 'ios' : 'android',
              })
            },
          ] as const,
        ]
      : []),
    [
      'Copy link',
      'doc.on.doc',
      <Glyph name="copy" size={14} />,
      () => copy(buildAppShareUrl(p.app._id), 'Link copied'),
    ],
    [
      'Share QR code',
      'qrcode',
      <Glyph name="qr" size={14} />,
      () => {
        hapticSelection()
        p.onQr()
      },
    ],
    ...(p.hasDev
      ? [
          [
            p.devOpen ? 'Hide agent endpoints' : 'Agent & API endpoints',
            'terminal',
            <PlatformIcon platform="mcp" size={14} />,
            () => {
              hapticSelection()
              p.onToggleDev()
            },
          ] as const,
        ]
      : []),
  ]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(TRIG, p.triggerCls)}
        aria-label={`More actions for ${p.app.name}`}
      >
        <Glyph name="more" size={16} />
      </DropdownMenuTrigger>
      <DropdownMenuContent sideOffset={6} align="end" className="min-w-50">
        {items.map(([lbl, ios, icon, fn]) => (
          <DropdownMenuItem key={lbl} onClick={fn}>
            <DropdownMenuItemIcon ios={{ name: ios }}>{icon}</DropdownMenuItemIcon>
            <span>{lbl}</span>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem destructive onClick={p.onDelete}>
          <DropdownMenuItemIcon ios={{ name: 'trash' }} className="text-destructive">
            <Glyph name="trash" size={14} />
          </DropdownMenuItemIcon>
          <span>Delete app</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ReleaseRow(p: {
  selected: boolean
  status: 'published' | 'pending' | 'archived' | 'error' | 'open'
  title: string
  muted?: boolean
  meta: ReactNode
  expanded?: boolean
  onClick: () => void
  trailing: ReactNode
  children?: ReactNode
}) {
  return (
    <div
      data-selected={p.selected ? 'true' : undefined}
      className="flex w-full flex-col border-b border-border py-1 hover:bg-accent data-[selected=true]:bg-muted"
    >
      <div className="flex w-full min-w-0 items-center justify-between gap-2.5">
        <button
          type="button"
          aria-expanded={p.expanded}
          onClick={p.onClick}
          className="flex min-w-0 flex-1 cursor-pointer items-center justify-start gap-2.5 rounded-lg border-0 bg-transparent px-0.5 py-1 text-left text-foreground"
        >
          <PreviewStatusIcon status={p.status} size={16} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span
              className={cn(
                'truncate text-sm font-semibold',
                p.muted ? 'text-muted-foreground' : 'text-foreground',
              )}
            >
              {p.title}
            </span>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
              {p.meta}
            </div>
          </div>
        </button>
        <div className="flex shrink-0 items-center gap-0.5">{p.trailing}</div>
      </div>
      {p.children}
    </div>
  )
}

function ProofDrawer({ appName, prev }: { appName: string; prev: AppPreviewItem }) {
  const c = prev.verification?.checks
  const issues = c
    ? (c.checkErrors ?? 0) +
      (c.overflows ?? 0) +
      (c.verifyFailed ?? 0) +
      (c.consoleErrors ?? 0) +
      (c.p0Count ?? 0) +
      (c.propertyTestsFailed ?? 0) +
      (c.assertionsFailed ?? 0)
    : 0
  const isVid = (u: AppPreviewItem['proofUrls'][number]) =>
    Boolean(u.contentType?.startsWith('video/') || u.device === 'video')
  const imgs = prev.proofUrls.filter((u) => !isVid(u))
  const vids = prev.proofUrls.filter(isVid)
  return (
    <div className="mb-1 flex w-full flex-col gap-2 rounded-lg border border-border bg-muted p-3">
      {prev.verification?.summary ? (
        <p className="m-0 text-xs leading-relaxed text-muted-foreground">
          {prev.verification.summary}
        </p>
      ) : null}
      {c || prev.verification?.commitSha ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {c ? (
            <Badge variant={issues === 0 ? 'success' : 'warning'}>
              {issues > 0
                ? `${issues} ${issues === 1 ? 'issue' : 'issues'}`
                : typeof prev.verification?.confidenceScore === 'number'
                  ? `Verified ${prev.verification.confidenceScore}/100`
                  : 'Checked'}
            </Badge>
          ) : null}
          {typeof c?.designScore === 'number' ? (
            <Badge variant="secondary">Design {c.designScore}/100</Badge>
          ) : null}
          {prev.verification?.commitSha ? (
            <Badge variant="secondary" className="font-mono">
              {prev.verification.commitSha.slice(0, 7)}
            </Badge>
          ) : null}
        </div>
      ) : null}
      {vids.map((v) => (
        <ProofVideo key={v.storageId} url={v.url} label={v.label} />
      ))}
      {imgs.length > 0 ? (
        <MediaViewer
          items={imgs.map((x, i) => ({
            id: x.storageId || `${x.url}-${i}`,
            url: x.url,
            alt: x.label ?? `${appName} ${x.device ?? 'preview'} proof`,
          }))}
        >
          <div className="flex flex-wrap items-center gap-2">
            {imgs.map((x, i) => (
              <MediaViewer.Thumbnail
                key={x.storageId || `${x.url}-${i}`}
                index={i}
                className="h-[118px] w-[76px] cursor-pointer overflow-hidden rounded-lg border border-input bg-card p-0"
              >
                <img src={x.url} alt="" className="block h-full w-full object-cover" />
              </MediaViewer.Thumbnail>
            ))}
          </div>
        </MediaViewer>
      ) : null}
    </div>
  )
}

export function AppDetailView(p: {
  app: AppItem
  embeddedInSplit?: boolean
  selectedPreviewUrl?: string | null
  onSelectPreviewUrl?: (url: string | null, label?: string | null) => void
}) {
  const ws = useWorkspace()
  const copy = useCopyToast()
  const {
    app,
    embeddedInSplit: split = false,
    selectedPreviewUrl: selUrl,
    onSelectPreviewUrl: onSelUrl,
  } = p
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'all' | 'open' | 'archived'>('all')
  const [qrOpen, setQrOpen] = useState(false)
  const [devOpen, setDevOpen] = useState(false)
  const [errDep, setErrDep] = useState<AppDeployment | null>(null)
  const [delOpen, setDelOpen] = useState(false)
  const [resumingId, setResumingId] = useState<string | null>(null)

  const access = app.access ?? 'owner',
    isOwner = access === 'owner',
    canWrite = isOwner || access === 'write'
  const webDep = app.deployments.find((d) => d.platform === 'web')
  const devSurfaces = isOwner ? DEV_PLATS.filter(([k]) => app.platforms.includes(k)) : []
  const canNearby = IS_MAC && (app.platforms.includes('ios') || app.platforms.includes('android'))
  const previews = canWrite ? ws.activeAppPreviews : []

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return previews.filter(
      (x) =>
        (filter !== 'open' || x.status !== 'archived') &&
        (filter !== 'archived' || x.status === 'archived') &&
        (!q ||
          x.previewSlug.toLowerCase().includes(q) ||
          humanizePreviewSlug(x.previewSlug).toLowerCase().includes(q) ||
          (x.branchId ?? '').toLowerCase().includes(q)),
    )
  }, [filter, previews, search])

  const onResume = async (prev: AppPreviewItem) => {
    if (resumingId) return
    hapticSelection()
    setResumingId(prev._id)
    try {
      await ws.resumePreview(prev._id)
      ws.showToast(`Resumed ${humanizePreviewSlug(prev.previewSlug)}`, 'success')
    } catch (e) {
      ws.showToast(
        e && typeof e === 'object' && 'data' in e && typeof e.data === 'string'
          ? e.data
          : 'Could not resume preview',
        'error',
      )
    } finally {
      setResumingId(null)
    }
  }

  const onPlat = (
    target: PlatformKey,
    dep?: AppDeployment,
    isPrev = false,
    branch?: string,
    siblings?: AppDeployment[],
  ) => {
    hapticSelection()
    if (dep && (dep.status === 'error' || dep.status === 'failed'))
      return void (canWrite && setErrDep(dep))
    if (!app.platforms.includes(target) && !isPrev)
      return void (
        isOwner &&
        ws.launchPromptInChat(`Enable ${target} builds for ${app.name}`, { autoSend: false })
      )
    if (target === 'web') {
      if (dep?.url && split && onSelUrl) {
        if (selUrl === dep.url) void openExternalUrl(dep.url)
        else onSelUrl(dep.url, isPrev ? (branch ?? 'Preview') : null)
      } else if (dep?.url) void openExternalUrl(dep.url)
      else ws.showToast('Web URL appears when build finishes')
    } else if (target === 'ios' || target === 'android') {
      if (IS_STORE) {
        const u = resolveStoreUrl(app, target, dep?.url)
        if (u) void openExternalUrl(u)
        else ws.showToast('Store listing not available yet')
      } else
        ws.openInstallSheet({
          app,
          platform: target,
          downloadUrl: dep?.url,
          preview: isPrev,
          branchLabel: branch,
          siblings,
        })
    } else if (target === 'macos' && !IS_STORE) {
      if (dep?.url) void openExternalUrl(dep.url)
      else ws.showToast('macOS build is packaging')
    }
  }

  const fixErr = (plat: PlatformKey, slug?: string) =>
    ws.launchPromptInChat(
      slug
        ? `Fix the ${plat} build error on preview ${slug} for ${app.name}`
        : `Fix the ${plat} build error for ${app.name}`,
      { autoSend: true },
    )
  const openShare = () => {
    hapticSelection()
    ws.openShareSheet({ app })
  }
  const openDomains = () => {
    hapticSelection()
    ws.openDomainsSheet({ app })
  }
  const editChat = () => ws.launchPromptInChat(`Update ${app.name}: `, { autoSend: false })
  const askDelete = () => {
    hapticNotification('warning')
    setDelOpen(true)
  }
  const menuShared = {
    app,
    canNearby,
    hasDev: devSurfaces.length > 0,
    devOpen,
    onQr: () => setQrOpen(true),
    onToggleDev: () => setDevOpen((v) => !v),
    onDelete: askDelete,
  }

  const prodPlats = RELEASE_PLATS.filter(
    (k) =>
      !(IS_STORE && k === 'macos') &&
      (app.deployments.some((d) => d.platform === k) || app.platforms.includes(k)),
  )
  const liveUrl = (webDep?.status === 'success' ? webDep.url : undefined) ?? app.url
  const platSummary = prodPlats.map((k) => PLATFORM_DISPLAY_NAMES[k] ?? k).join(' · ')
  const badge =
    access === 'read'
      ? (['Read only', 'secondary'] as const)
      : access === 'write'
        ? (['Collaborator', 'info'] as const)
        : app.visibility === 'public'
          ? (['Public', 'success'] as const)
          : app.visibility === 'unlisted'
            ? (['Unlisted', 'secondary'] as const)
            : null

  const renderChip = (
    key: string,
    plat: PlatformKey,
    dep: AppDeployment | undefined,
    ariaLabel: string,
    isPrev: boolean,
    branch: string,
    siblings: AppDeployment[],
    slug?: string,
  ) => (
    <PlatformStatusChip
      key={key}
      platform={plat}
      deployment={dep}
      ariaLabel={ariaLabel}
      onReadyPress={() => onPlat(plat, dep, isPrev, branch, siblings)}
      onFixError={isOwner ? (f) => fixErr(f.platform, slug) : undefined}
    />
  )

  return (
    <div
      className={cn(
        'mx-auto box-border flex w-full flex-col gap-3 [container-type:inline-size]',
        split
          ? 'max-w-full px-3.5 pt-3 pb-8'
          : cn(
              'max-w-[780px] px-4 pt-4 md:pb-10',
              platform === 'android'
                ? 'pb-[calc(24px+env(safe-area-inset-bottom,0px))]'
                : 'pb-[calc(96px+env(safe-area-inset-bottom,0px))]',
            ),
      )}
    >
      {!split ? (
        <header className="flex flex-wrap items-center justify-between gap-4 pt-2 pb-1">
          <div className="flex min-w-[min(100%,220px)] flex-[1_1_240px] items-center gap-3.5">
            <AppGlyphTile name={app.name} slug={app.slug} iconUrl={app.iconUrl} size={56} />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h2 className="m-0 truncate text-[22px] leading-tight font-semibold tracking-tight text-foreground">
                  {app.name}
                </h2>
                {badge ? <Badge variant={badge[1]}>{badge[0]}</Badge> : null}
              </div>
              <span className="truncate text-xs font-medium text-muted-foreground">
                {platSummary ? `${platSummary} · ` : ''}
                {formatRelativeTime(app.lastActivityAt)}
              </span>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {liveUrl ? (
              <ActionBtn
                brand
                className="px-4"
                aria-label={`Open ${app.name}`}
                onClick={() => {
                  hapticSelection()
                  void openExternalUrl(liveUrl)
                }}
              >
                Open
                <Glyph name="external" size={13.5} />
              </ActionBtn>
            ) : null}
            {isOwner ? (
              <>
                <ActionBtn
                  variant="secondary"
                  className="px-3.5"
                  aria-label={`Share ${app.name}`}
                  onClick={openShare}
                >
                  <Glyph name="share" size={14} />
                  Share
                </ActionBtn>
                <ActionBtn
                  variant="secondary"
                  brand={!liveUrl}
                  className="px-3.5"
                  aria-label={`Edit ${app.name} in Chat`}
                  onClick={editChat}
                >
                  <Glyph name="chat" size={14} />
                  Edit in Chat
                </ActionBtn>
                <AppActionsMenu
                  {...menuShared}
                  showShare
                  triggerCls="h-11 w-11 border border-border bg-transparent sm:h-9 sm:w-9"
                />
              </>
            ) : (
              <>
                <ActionBtn
                  variant="secondary"
                  className="px-3.5"
                  aria-label={`Copy link for ${app.name}`}
                  onClick={() => copy(buildAppShareUrl(app._id), 'Link copied')}
                >
                  <Glyph name="copy" size={14} />
                  Copy link
                </ActionBtn>
                <IconBtn
                  icon="qr"
                  size={15}
                  label={`Share QR code for ${app.name}`}
                  className="h-11 w-11 border border-border sm:h-9 sm:w-9"
                  onClick={() => {
                    hapticSelection()
                    setQrOpen(true)
                  }}
                />
              </>
            )}
          </div>
        </header>
      ) : null}

      {!split ? (
        <LivePreview
          app={app}
          url={webDep?.url}
          building={webDep?.status === 'building' || webDep?.status === 'pending'}
          isDemo={ws.isDemo}
        />
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="font-medium">{canWrite ? 'Releases' : 'Downloads'}</span>
          {canWrite && previews.length > 0 ? (
            <span className="font-semibold tabular-nums">· {1 + previews.length}</span>
          ) : null}
        </div>
        {split && isOwner ? (
          <div className="flex shrink-0 items-center gap-1">
            <ActionBtn
              variant="secondary"
              className="min-h-11 px-3 sm:min-h-8"
              aria-label={`Share ${app.name}`}
              onClick={openShare}
            >
              <Glyph name="share" size={13} />
              Share
            </ActionBtn>
            {ws.activeTab !== 'chat' ? (
              <ActionBtn
                variant="default"
                className="min-h-11 px-2.5 sm:min-h-8"
                aria-label={`Edit ${app.name} in Chat`}
                onClick={editChat}
              >
                <Glyph name="chat" size={13.5} />
                Chat
              </ActionBtn>
            ) : null}
            <AppActionsMenu
              {...menuShared}
              showShare={false}
              triggerCls="h-11 w-11 border-0 bg-transparent sm:h-8 sm:w-8"
            />
          </div>
        ) : null}
      </div>

      {devOpen && devSurfaces.length > 0 ? (
        <div aria-label="Developer endpoints" className="flex flex-wrap items-center gap-1.5 py-1">
          {devSurfaces.map(([k, lbl]) => (
            <ActionBtn
              key={k}
              variant="secondary"
              className="min-h-11 gap-1.5 px-2.5 sm:min-h-8"
              aria-label={`Copy ${lbl} endpoint`}
              onClick={() => copy(devSurfaceCommand(app.slug, k), 'Copied')}
            >
              <PlatformIcon platform={k} size={13.5} />
              {lbl}
              <Glyph name="copy" size={11} color="var(--muted-foreground)" />
            </ActionBtn>
          ))}
        </div>
      ) : null}

      {errDep ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-destructive/10 p-3"
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-destructive">
              <PlatformIcon platform={errDep.platform} size={13.5} />
              <span>{PLATFORM_DISPLAY_NAMES[errDep.platform] ?? errDep.platform} build failed</span>
            </div>
            <div className="mt-0.5 text-xs text-muted-foreground">
              {errDep.errorMessage || 'Check build logs in Chat.'}
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {isOwner ? (
              <ActionBtn
                variant="default"
                className="min-h-11 sm:min-h-8"
                onClick={() => {
                  const plat = errDep.platform
                  setErrDep(null)
                  fixErr(plat)
                }}
              >
                Fix in Chat
              </ActionBtn>
            ) : null}
            <IconBtn icon="close" label="Dismiss error" onClick={() => setErrDep(null)} />
          </div>
        </div>
      ) : null}

      {canWrite && (previews.length > 5 || Boolean(search)) ? (
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-input bg-card px-2">
            <Glyph name="search" size={13} color="var(--muted-foreground)" />
            <input
              type="search"
              aria-label="Filter previews"
              placeholder="Filter branches"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="min-h-8 w-full min-w-0 flex-1 border-0 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
            />
          </div>
          <ChipGroup
            value={filter}
            options={[
              ['all', 'All'],
              ['open', 'Open'],
              ['archived', 'Archived'],
            ]}
            onChange={setFilter}
            className="sm:min-h-7"
          />
        </div>
      ) : null}

      <DomainsSummaryRow
        app={app}
        isDemo={ws.isDemo}
        isAuthenticated={ws.isAuthenticated}
        onOpenDomains={openDomains}
      />

      <section
        aria-label="Production and branch previews"
        className="flex w-full flex-col border-t border-border"
      >
        <ReleaseRow
          selected={Boolean(split && (!selUrl || (webDep?.url && selUrl === webDep.url)))}
          status={depStatus(app.deployments)}
          title="Production"
          meta={<span className="font-mono">main · {formatRelativeTime(app.lastActivityAt)}</span>}
          onClick={() => {
            hapticSelection()
            if (split && onSelUrl) onSelUrl(webDep?.url ?? null, null)
            else if (webDep?.url) void openExternalUrl(webDep.url)
          }}
          trailing={prodPlats.map((plat) => {
            const dep = app.deployments.find((d) => d.platform === plat)
            return renderChip(
              plat,
              plat,
              dep,
              `${plat} production${dep?.status ? ` (${dep.status})` : ''}`,
              false,
              'Production',
              app.deployments,
            )
          })}
        />
        {filtered.map((prev) => {
          const pWeb = prev.deployments.find((d) => d.platform === 'web')
          const pIos = prev.deployments.find((d) => d.platform === 'ios')
          const pAnd = prev.deployments.find((d) => d.platform === 'android')
          const title = humanizePreviewSlug(prev.previewSlug)
          const hasProof = Boolean(prev.verification || prev.proofUrls.length > 0)
          const open = expandedId === prev._id
          return (
            <ReleaseRow
              key={prev._id}
              selected={Boolean(split && pWeb?.url && selUrl === pWeb.url)}
              status={depStatus(
                prev.deployments,
                prev.status === 'archived',
                prev.status === 'pending',
              )}
              title={title}
              muted={prev.status === 'archived'}
              expanded={hasProof ? open : undefined}
              meta={
                <>
                  <span className="font-mono">{prev.branchId ?? prev.previewSlug}</span>
                  <span>· {formatRelativeTime(prev._creationTime)}</span>
                  {prev.proofUrls.length > 0 ? <Badge variant="secondary">Proof</Badge> : null}
                </>
              }
              onClick={() => {
                hapticSelection()
                if (split && onSelUrl && pWeb?.url) onSelUrl(pWeb.url, title)
                if (hasProof) setExpandedId((c) => (c === prev._id ? null : prev._id))
                else if (!split && pWeb?.url) void openExternalUrl(pWeb.url)
              }}
              trailing={
                <>
                  {prev.status === 'archived' ? (
                    <ActionBtn
                      variant="secondary"
                      className="px-3"
                      disabled={resumingId === prev._id}
                      onClick={() => void onResume(prev)}
                    >
                      {resumingId === prev._id ? 'Resuming…' : 'Resume'}
                    </ActionBtn>
                  ) : null}
                  {prev.deployments
                    .filter((d) => !(IS_STORE && d.platform === 'macos'))
                    .map((d) =>
                      renderChip(
                        d._id,
                        d.platform,
                        d,
                        `Open ${d.platform} preview for ${title}`,
                        true,
                        title,
                        prev.deployments,
                        prev.previewSlug,
                      ),
                    )}
                  {IS_MAC && Boolean(pIos || pAnd) ? (
                    <IconBtn
                      icon="device-install"
                      size={14.5}
                      label={`Install ${title} to nearby device`}
                      onClick={() =>
                        ws.openNearbySheet({
                          app,
                          branchLabel: title,
                          iosUrl: pIos?.url,
                          androidUrl: pAnd?.url,
                          platform: pIos ? 'ios' : 'android',
                        })
                      }
                    />
                  ) : null}
                </>
              }
            >
              {open && hasProof ? <ProofDrawer appName={app.name} prev={prev} /> : null}
            </ReleaseRow>
          )
        })}
      </section>

      {qrOpen ? (
        <Suspense fallback={null}>
          <QrShareModal open onOpenChange={setQrOpen} app={app} />
        </Suspense>
      ) : null}
      <DeleteAppDialog app={app} open={delOpen} onOpenChange={setDelOpen} />
    </div>
  )
}
