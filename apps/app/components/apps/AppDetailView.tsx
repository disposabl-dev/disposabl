import { platform } from 'one'
import { Button, MediaViewer } from 'one/ui'
import { lazy, Suspense, useMemo, useState, type ReactNode } from 'react'
import {
  Badge,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuItemIcon,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@disposabl/kit/client/ui'
import { cn } from '@disposabl/kit/client/ui/utils'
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
import { appShareUrl } from '../../lib/urlSync'
import { AppGlyphTile } from '../design/Brand'
import { Glyph, PlatformIcon, PreviewStatusIcon } from '../design/Icons'
import { DEV_PLATFORM_OPTIONS } from '../design/PlatformSelector'
import { DomainsSummaryRow } from '../domains/DomainsSummaryRow'
import { StorePreviewSummaryRow } from '../publish/StorePreviewSummaryRow'
import {
  ActionBtn,
  AlertBox,
  ChipGroup,
  DeleteAppDialog,
  IconBtn,
  MetaStack,
  SearchBox,
  useBusyTask,
  useCopyToast,
} from '../shared/SettingRow'
import { useWorkspace } from '../shell/WorkspaceContext'
import { LivePreview } from './LivePreview'
import { PlatformStatusChip } from './PlatformStatusChip'
import { ProofVideo } from './ProofVideo'

const QrShareModal = lazy(() =>
  import('./InstallModals').then((m) => ({ default: m.QrShareModal })),
)
const IS_STORE = platform === 'ios' || platform === 'android'
const IS_MAC = platform === 'macos'
const RELEASE_PLATS: readonly PlatformKey[] = ['web', 'ios', 'android', 'macos']
const TRIG =
  'inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
const ROW_BTN =
  'flex min-w-0 flex-1 cursor-pointer items-center justify-start gap-2.5 rounded-lg border-0 bg-transparent px-0.5 py-1 text-left text-foreground'

const tap = (fn: () => void) => () => {
  hapticSelection()
  fn()
}
const depOf = (deps: AppDeployment[], k: PlatformKey) => deps.find((d) => d.platform === k)
const depStatus = (deps: AppDeployment[], archived?: boolean, pending?: boolean) =>
  deps.some((d) => d.status === 'error' || d.status === 'failed')
    ? 'error'
    : pending || deps.some((d) => d.status === 'building' || d.status === 'pending')
      ? 'pending'
      : archived
        ? 'archived'
        : 'published'

type MenuProps = {
  app: AppItem
  showShare: boolean
  canNearby: boolean
  hasDev: boolean
  devOpen: boolean
  triggerCls: string
  onQr: () => void
  onToggleDev: () => void
  onDelete: () => void
}
function AppActionsMenu(p: MenuProps) {
  const ws = useWorkspace()
  const copy = useCopyToast()
  const { app } = p
  const items = [
    p.showShare &&
      (['Share & visibility', 'person.2', 'share', tap(() => ws.openShareSheet({ app }))] as const),
    ['App settings', 'gearshape', 'settings', tap(() => ws.openAppSettingsSheet({ app }))] as const,
    ['Custom domains', 'globe', 'globe', tap(() => ws.openDomainsSheet({ app }))] as const,
    (app.platforms.includes('ios') || app.platforms.includes('macos')) &&
      ([
        'App Store preview',
        'bag',
        'external',
        tap(() => ws.openAppSection(app, 'app-store')),
      ] as const),
    app.platforms.includes('android') &&
      ([
        'Play Store preview',
        'bag',
        'external',
        tap(() => ws.openAppSection(app, 'play-store')),
      ] as const),
    p.canNearby &&
      ([
        'Install nearby',
        'iphone.and.arrow.forward',
        'device-install',
        tap(() =>
          ws.openNearbySheet({
            app,
            iosUrl: depOf(app.deployments, 'ios')?.url,
            androidUrl: depOf(app.deployments, 'android')?.url,
            platform: app.platforms.includes('ios') ? 'ios' : 'android',
          }),
        ),
      ] as const),
    ['Copy link', 'doc.on.doc', 'copy', () => copy(appShareUrl(app._id), 'Link copied')] as const,
    ['Share QR code', 'qrcode', 'qr', tap(p.onQr)] as const,
    p.hasDev &&
      ([
        p.devOpen ? 'Hide agent endpoints' : 'Agent & API endpoints',
        'terminal',
        'mcp',
        tap(p.onToggleDev),
      ] as const),
  ].filter((x): x is Exclude<typeof x, false> => Boolean(x))

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(TRIG, p.triggerCls)}
        aria-label={`More actions for ${app.name}`}
      >
        <Glyph name="more" size={16} />
      </DropdownMenuTrigger>
      <DropdownMenuContent sideOffset={6} align="end" className="min-w-50">
        {items.map(([lbl, ios, icon, fn]) => (
          <DropdownMenuItem key={lbl} onClick={fn}>
            <DropdownMenuItemIcon ios={{ name: ios }}>
              {icon === 'mcp' ? (
                <PlatformIcon platform="mcp" size={14} />
              ) : (
                <Glyph name={icon} size={14} />
              )}
            </DropdownMenuItemIcon>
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

type RowP = {
  selected: boolean
  status: 'published' | 'pending' | 'archived' | 'error' | 'open'
  title: string
  muted?: boolean
  meta: ReactNode
  expanded?: boolean
  onClick: () => void
  trailing: ReactNode
  children?: ReactNode
}
const ReleaseRow = (p: RowP) => (
  <div
    data-selected={p.selected ? 'true' : undefined}
    className="flex w-full flex-col border-b border-border py-1 hover:bg-accent data-[selected=true]:bg-muted"
  >
    <div className="flex w-full min-w-0 items-center justify-between gap-2.5">
      <Button aria-expanded={p.expanded} onClick={p.onClick} className={ROW_BTN}>
        <PreviewStatusIcon status={p.status} size={16} />
        <MetaStack
          title={p.title}
          titleCls={cn(
            'truncate font-semibold',
            p.muted ? 'text-muted-foreground' : 'text-foreground',
          )}
          sub={
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
              {p.meta}
            </div>
          }
        />
      </Button>
      <div className="flex shrink-0 items-center gap-0.5">{p.trailing}</div>
    </div>
    {p.children}
  </div>
)

function ProofDrawer({ appName, prev }: { appName: string; prev: AppPreviewItem }) {
  const v = prev.verification
  const c = v?.checks
  const issues = c
    ? [
        c.checkErrors,
        c.overflows,
        c.verifyFailed,
        c.consoleErrors,
        c.p0Count,
        c.propertyTestsFailed,
        c.assertionsFailed,
      ].reduce((a: number, b) => a + (b ?? 0), 0)
    : 0
  const isVid = (u: AppPreviewItem['proofUrls'][number]) =>
    Boolean(u.contentType?.startsWith('video/') || u.device === 'video')
  const imgs = prev.proofUrls.filter((u) => !isVid(u))
  return (
    <div className="mb-1 flex w-full flex-col gap-2 rounded-lg border border-border bg-muted p-3">
      {v?.summary ? (
        <p className="m-0 text-xs leading-relaxed text-muted-foreground">{v.summary}</p>
      ) : null}
      {c || v?.commitSha ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {c ? (
            <Badge variant={issues === 0 ? 'success' : 'warning'}>
              {issues > 0
                ? `${issues} ${issues === 1 ? 'issue' : 'issues'}`
                : typeof v?.confidenceScore === 'number'
                  ? `Verified ${v.confidenceScore}/100`
                  : 'Checked'}
            </Badge>
          ) : null}
          {typeof c?.designScore === 'number' ? (
            <Badge variant="secondary">Design {c.designScore}/100</Badge>
          ) : null}
          {v?.commitSha ? (
            <Badge variant="secondary" className="font-mono">
              {v.commitSha.slice(0, 7)}
            </Badge>
          ) : null}
        </div>
      ) : null}
      {prev.proofUrls.filter(isVid).map((u) => (
        <ProofVideo key={u.storageId} url={u.url} label={u.label} />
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

type DetailProps = {
  app: AppItem
  embeddedInSplit?: boolean
  selectedPreviewUrl?: string | null
  onSelectPreviewUrl?: (url: string | null, label?: string | null) => void
}
export function AppDetailView({
  app,
  embeddedInSplit: split = false,
  selectedPreviewUrl: selUrl,
  onSelectPreviewUrl: onSelUrl,
}: DetailProps) {
  const ws = useWorkspace()
  const copy = useCopyToast()
  const { isBusy, run } = useBusyTask()
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'all' | 'open' | 'archived'>('all')
  const [qrOpen, setQrOpen] = useState(false)
  const [devOpen, setDevOpen] = useState(false)
  const [errDep, setErrDep] = useState<AppDeployment | null>(null)
  const [delOpen, setDelOpen] = useState(false)

  const access = app.access ?? 'owner'
  const isOwner = access === 'owner'
  const canWrite = isOwner || access === 'write'
  const webDep = depOf(app.deployments, 'web')
  const devSurfaces = isOwner
    ? DEV_PLATFORM_OPTIONS.filter((o) => app.platforms.includes(o.key))
    : []
  const canNearby = IS_MAC && (app.platforms.includes('ios') || app.platforms.includes('android'))
  const previews = canWrite ? ws.activeAppPreviews : []

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return previews.filter(
      (x) =>
        (filter !== 'open' || x.status !== 'archived') &&
        (filter !== 'archived' || x.status === 'archived') &&
        (!q ||
          [x.previewSlug, humanizePreviewSlug(x.previewSlug), x.branchId ?? ''].some((s) =>
            s.toLowerCase().includes(q),
          )),
    )
  }, [filter, previews, search])

  const onPlat = (
    target: PlatformKey,
    dep?: AppDeployment,
    preview = false,
    branchLabel?: string,
    siblings?: AppDeployment[],
  ) => {
    hapticSelection()
    if (dep && (dep.status === 'error' || dep.status === 'failed'))
      return void (canWrite && setErrDep(dep))
    if (!app.platforms.includes(target) && !preview)
      return void (
        isOwner &&
        ws.launchPromptInChat(`Enable ${target} builds for ${app.name}`, { autoSend: false })
      )
    if (target === 'web') {
      if (!dep?.url) ws.showToast('Web URL appears when build finishes')
      else if (split && onSelUrl && selUrl !== dep.url)
        onSelUrl(dep.url, preview ? (branchLabel ?? 'Preview') : null)
      else void openExternalUrl(dep.url)
    } else if (target === 'ios' || target === 'android') {
      if (!IS_STORE)
        ws.openInstallSheet({
          app,
          platform: target,
          downloadUrl: dep?.url,
          preview,
          branchLabel,
          siblings,
        })
      else {
        const u = resolveStoreUrl(app, target, dep?.url)
        if (u) void openExternalUrl(u)
        else ws.showToast('Store listing not available yet')
      }
    } else if (target === 'macos' && !IS_STORE) {
      if (dep?.url) void openExternalUrl(dep.url)
      else ws.showToast('macOS build is packaging')
    }
  }

  const fixErr = (plat: PlatformKey, slug?: string) =>
    ws.launchPromptInChat(
      `Fix the ${plat} build error${slug ? ` on preview ${slug}` : ''} for ${app.name}`,
      { autoSend: true },
    )
  const openShare = tap(() => ws.openShareSheet({ app }))
  const editChat = () => ws.launchPromptInChat(`Update ${app.name}: `, { autoSend: false })
  const menuProps = {
    app,
    canNearby,
    hasDev: devSurfaces.length > 0,
    devOpen,
    onQr: () => setQrOpen(true),
    onToggleDev: () => setDevOpen((v) => !v),
    onDelete: () => {
      hapticNotification('warning')
      setDelOpen(true)
    },
  }
  const prodPlats = RELEASE_PLATS.filter(
    (k) =>
      !(IS_STORE && k === 'macos') &&
      (Boolean(depOf(app.deployments, k)) || app.platforms.includes(k)),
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
        <>
          <header className="flex flex-wrap items-center justify-between gap-4 pt-2 pb-1">
            <div className="flex min-w-[min(100%,220px)] flex-[1_1_240px] items-center gap-3.5">
              <AppGlyphTile name={app.name} slug={app.slug} iconUrl={app.iconUrl} size={56} />
              <MetaStack
                title={
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <h2 className="m-0 truncate text-[22px] leading-tight font-semibold tracking-tight text-foreground">
                      {app.name}
                    </h2>
                    {badge ? <Badge variant={badge[1]}>{badge[0]}</Badge> : null}
                  </div>
                }
                sub={`${platSummary ? `${platSummary} · ` : ''}${formatRelativeTime(app.lastActivityAt)}`}
                subCls="truncate font-medium"
              />
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {liveUrl ? (
                <ActionBtn
                  brand
                  endIcon="external"
                  className="px-4"
                  aria-label={`Open ${app.name}`}
                  onClick={tap(() => void openExternalUrl(liveUrl))}
                >
                  Open
                </ActionBtn>
              ) : null}
              {isOwner ? (
                <>
                  <ActionBtn
                    variant="secondary"
                    icon="share"
                    className="px-3.5"
                    aria-label={`Share ${app.name}`}
                    onClick={openShare}
                  >
                    Share
                  </ActionBtn>
                  <ActionBtn
                    variant="secondary"
                    brand={!liveUrl}
                    icon="chat"
                    className="px-3.5"
                    aria-label={`Edit ${app.name} in Chat`}
                    onClick={editChat}
                  >
                    Edit in Chat
                  </ActionBtn>
                  <AppActionsMenu
                    {...menuProps}
                    showShare
                    triggerCls="h-11 w-11 border border-border bg-transparent sm:h-9 sm:w-9"
                  />
                </>
              ) : (
                <>
                  <ActionBtn
                    variant="secondary"
                    icon="copy"
                    className="px-3.5"
                    aria-label={`Copy link for ${app.name}`}
                    onClick={() => copy(appShareUrl(app._id), 'Link copied')}
                  >
                    Copy link
                  </ActionBtn>
                  <IconBtn
                    icon="qr"
                    size={15}
                    label={`Share QR code for ${app.name}`}
                    className="h-11 w-11 border border-border sm:h-9 sm:w-9"
                    onClick={tap(() => setQrOpen(true))}
                  />
                </>
              )}
            </div>
          </header>
          <LivePreview
            app={app}
            url={webDep?.url}
            building={webDep?.status === 'building' || webDep?.status === 'pending'}
            isDemo={ws.isDemo}
          />
        </>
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
              compact
              icon="share"
              className="px-3"
              aria-label={`Share ${app.name}`}
              onClick={openShare}
            >
              Share
            </ActionBtn>
            {ws.activeTab !== 'chat' ? (
              <ActionBtn
                variant="default"
                compact
                icon="chat"
                className="px-2.5"
                aria-label={`Edit ${app.name} in Chat`}
                onClick={editChat}
              >
                Chat
              </ActionBtn>
            ) : null}
            <AppActionsMenu
              {...menuProps}
              showShare={false}
              triggerCls="h-11 w-11 border-0 bg-transparent sm:h-8 sm:w-8"
            />
          </div>
        ) : null}
      </div>

      {devOpen && devSurfaces.length > 0 ? (
        <div aria-label="Developer endpoints" className="flex flex-wrap items-center gap-1.5 py-1">
          {devSurfaces.map(({ key, label }) => (
            <ActionBtn
              key={key}
              variant="secondary"
              compact
              className="gap-1.5 px-2.5"
              aria-label={`Copy ${label} endpoint`}
              onClick={() => copy(devSurfaceCommand(app.slug, key), 'Copied')}
            >
              <PlatformIcon platform={key} size={13.5} />
              {label}
              <Glyph name="copy" size={11} color="var(--muted-foreground)" />
            </ActionBtn>
          ))}
        </div>
      ) : null}

      {errDep ? (
        <AlertBox className="justify-between gap-3 border-transparent p-3">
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
                compact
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
        </AlertBox>
      ) : null}

      {canWrite && (previews.length > 5 || Boolean(search)) ? (
        <div className="flex flex-wrap items-center gap-2">
          <SearchBox
            value={search}
            onChange={setSearch}
            ariaLabel="Filter previews"
            placeholder="Filter branches"
            iconSize={13}
            className="min-h-8 min-w-0 flex-1 px-2"
            inputCls="min-h-8 text-xs"
          />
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

      <DomainsSummaryRow app={app} onOpenDomains={tap(() => ws.openDomainsSheet({ app }))} />
      {(app.access ?? 'owner') === 'owner' || app.access === 'write' ? (
        <StorePreviewSummaryRow
          app={app}
          onOpenStore={(store) => {
            hapticSelection()
            ws.openAppSection(app, store)
          }}
        />
      ) : null}

      <section
        aria-label="Production and branch previews"
        className="flex w-full flex-col border-t border-border"
      >
        <ReleaseRow
          selected={Boolean(split && (!selUrl || (webDep?.url && selUrl === webDep.url)))}
          status={depStatus(app.deployments)}
          title="Production"
          meta={<span className="font-mono">main · {formatRelativeTime(app.lastActivityAt)}</span>}
          onClick={tap(() => {
            if (split && onSelUrl) onSelUrl(webDep?.url ?? null, null)
            else if (webDep?.url) void openExternalUrl(webDep.url)
          })}
          trailing={prodPlats.map((plat) => {
            const dep = depOf(app.deployments, plat)
            return (
              <PlatformStatusChip
                key={plat}
                platform={plat}
                deployment={dep}
                ariaLabel={`${plat} production${dep?.status ? ` (${dep.status})` : ''}`}
                onReadyPress={() => onPlat(plat, dep, false, 'Production', app.deployments)}
                onFixError={isOwner ? (f) => fixErr(f.platform) : undefined}
              />
            )
          })}
        />
        {filtered.map((prev) => {
          const pWeb = depOf(prev.deployments, 'web')
          const pIos = depOf(prev.deployments, 'ios')
          const pAnd = depOf(prev.deployments, 'android')
          const title = humanizePreviewSlug(prev.previewSlug)
          const hasProof = Boolean(prev.verification || prev.proofUrls.length > 0)
          const open = expandedId === prev._id
          const resuming = isBusy(`resume:${prev._id}`)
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
              onClick={tap(() => {
                if (split && onSelUrl && pWeb?.url) onSelUrl(pWeb.url, title)
                if (hasProof) setExpandedId((c) => (c === prev._id ? null : prev._id))
                else if (!split && pWeb?.url) void openExternalUrl(pWeb.url)
              })}
              trailing={
                <>
                  {prev.status === 'archived' ? (
                    <ActionBtn
                      variant="secondary"
                      className="px-3"
                      disabled={resuming}
                      onClick={() =>
                        void run(
                          `resume:${prev._id}`,
                          async () => {
                            hapticSelection()
                            await ws.resumePreview(prev._id)
                            ws.showToast(`Resumed ${title}`, 'success')
                          },
                          { fallback: 'Could not resume preview' },
                        )
                      }
                    >
                      {resuming ? 'Resuming…' : 'Resume'}
                    </ActionBtn>
                  ) : null}
                  {prev.deployments
                    .filter((d) => !(IS_STORE && d.platform === 'macos'))
                    .map((d) => (
                      <PlatformStatusChip
                        key={d._id}
                        platform={d.platform}
                        deployment={d}
                        ariaLabel={`Open ${d.platform} preview for ${title}`}
                        onReadyPress={() => onPlat(d.platform, d, true, title, prev.deployments)}
                        onFixError={
                          isOwner ? (f) => fixErr(f.platform, prev.previewSlug) : undefined
                        }
                      />
                    ))}
                  {IS_MAC && (pIos || pAnd) ? (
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
