import { cn } from '@disposabl/kit/client/ui/utils'
import { platform, useSafeAreaInsets } from 'one'
import { Menu as M, Scroll } from 'one/ui'
import { useEffect, useRef, useState } from 'react'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import { resolveAppLiveUrl } from '../../lib/types'
import { AppDetailView } from '../apps/AppDetailView'
import { LivePreview } from '../apps/LivePreview'
import type { PreviewAppearance, PreviewViewportPreset } from '../apps/previewAnnotation'
import { SandboxCanvasFrame } from '../apps/SandboxCanvasFrame'
import { SharedAppView } from '../apps/SharedAppView'
import { AppGlyphTile, DisposablInlineLoader } from '../design/Brand'
import { Glyph, type GlyphName } from '../design/Icons'
import { MENU_CLS } from '../design/PlatformSelector'
import { StorePreviewWorkspace } from '../publish/StorePreviewWorkspace'
import { AppSettingsWorkspace } from '../settings/AppSettingsModal'
import { ActionBtn } from '../shared/SettingRow'
import { AppSectionBar } from '../shell/NavChrome'
import { useWorkspace } from '../shell/WorkspaceContext'

const BTN =
  'inline-flex cursor-pointer items-center justify-center border-0 select-none transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none'
const ICON_BASE = `${BTN} shrink-0 rounded-lg bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground active:opacity-80`
const ICON_CLS = {
  desktop: `${ICON_BASE} h-9 w-9 min-h-9 min-w-9`,
  touch: `${ICON_BASE} h-11 w-11 min-h-11 min-w-11`,
  android: `${ICON_BASE} h-12 w-12 min-h-12 min-w-12`,
} as const
const APP_TRIG_BASE = `${BTN} min-w-0 shrink justify-start gap-2 rounded-lg bg-transparent px-2 text-[13.5px] font-semibold text-foreground hover:bg-accent active:opacity-80`
const APP_TRIG = {
  desktop: `${APP_TRIG_BASE} min-h-9`,
  touch: `${APP_TRIG_BASE} min-h-11`,
  android: `${APP_TRIG_BASE} min-h-12`,
} as const
const PREV_PILL_BASE = `${BTN} max-w-[148px] shrink gap-1.5 rounded-lg bg-secondary px-2.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground active:opacity-80`
const PREV_PILL = {
  desktop: `${PREV_PILL_BASE} min-h-8`,
  touch: `${PREV_PILL_BASE} min-h-11`,
  android: `${PREV_PILL_BASE} min-h-12`,
} as const
const IPAD_TOP_TABS_CLEARANCE = 60
const SCROLL = { flex: 1, minHeight: 0 } as const

type TouchTarget = 'desktop' | 'touch' | 'android'

const navIcon = (label: string, icon: GlyphName, onClick: () => void, cls: string) => (
  <button type="button" className={cls} aria-label={label} onClick={onClick}>
    <Glyph name={icon} size={15} />
  </button>
)
const radios = (items: ReadonlyArray<readonly [string, string]>, close: boolean, itemCls: string) =>
  items.map(([id, label]) => (
    <M.RadioItem key={id} value={id} closeOnClick={close} className={itemCls}>
      <span className="flex-1">{label}</span>
      <M.RadioItemIndicator>
        <Glyph name="check" size={13} />
      </M.RadioItemIndicator>
    </M.RadioItem>
  ))
const checkItem = (
  label: string,
  icon: GlyphName,
  name: 'scope' | 'iphone',
  checked: boolean,
  onChange: (c: boolean) => void,
  itemCls: string,
) => (
  <M.CheckboxItem
    className={itemCls}
    checked={checked}
    closeOnClick
    onCheckedChange={(c) => {
      hapticSelection()
      onChange(c)
    }}
  >
    <M.ItemIcon ios={{ name }}>
      <Glyph name={icon} size={14} />
    </M.ItemIcon>
    <span className="flex-1">{label}</span>
    <M.CheckboxItemIndicator>
      <Glyph name="check" size={13} color="var(--brand)" />
    </M.CheckboxItemIndicator>
  </M.CheckboxItem>
)

type Ui = {
  vp: PreviewViewportPreset
  theme: PreviewAppearance
  annotate: boolean
  reload: number
  preview: { url: string; label: string | null } | null
}
type PreviewMode = 'canvas' | 'live'
type Props = {
  onClose?: () => void
  compact?: boolean
  safeTop?: boolean
  ipadTopClear?: boolean
}

function ModeToggle({
  mode,
  onChange,
  target,
}: {
  mode: PreviewMode
  onChange: (next: PreviewMode) => void
  target: TouchTarget
}) {
  const btnSize =
    target === 'android'
      ? 'min-h-12 min-w-12 rounded-lg px-3 text-xs'
      : target === 'touch'
        ? 'min-h-11 min-w-11 rounded-lg px-3 text-xs'
        : 'h-7 rounded-[7px] px-2.5 text-xs'
  return (
    <div
      role="group"
      aria-label="Preview source"
      className={cn(
        'inline-flex shrink-0 items-center bg-secondary',
        target === 'desktop' ? 'gap-0.5 rounded-[10px] p-[3px]' : 'gap-1 rounded-xl p-1',
      )}
    >
      {(
        [
          ['canvas', 'Canvas'],
          ['live', 'Live'],
        ] as const
      ).map(([id, label]) => (
        <button
          key={id}
          type="button"
          aria-pressed={mode === id}
          onClick={() => {
            hapticSelection()
            onChange(id)
          }}
          className={cn(
            BTN,
            btnSize,
            'shrink-0 font-medium',
            mode === id
              ? 'bg-card text-foreground shadow-xs'
              : 'bg-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

export function WorkspaceRightPanel({
  onClose,
  compact = false,
  safeTop = false,
  ipadTopClear = false,
}: Props) {
  const ws = useWorkspace()
  const insets =
    typeof useSafeAreaInsets === 'function' ? useSafeAreaInsets() : { top: 0, right: 0 }
  const isAndroid = platform === 'android'
  const isIos = platform === 'ios'
  const duo = isIos && insets.right >= 12
  const isTouch = isAndroid || isIos || compact
  const isNarrowHeader = compact || duo
  const touchTarget: TouchTarget = isAndroid ? 'android' : isTouch ? 'touch' : 'desktop'
  const isDesktopFlush = !safeTop && !duo && !ipadTopClear && !isTouch
  const iconCls = ICON_CLS[touchTarget]
  const appTrigCls = APP_TRIG[touchTarget]
  const prevPillCls = PREV_PILL[touchTarget]
  const menuItemCls = cn(
    MENU_CLS.item,
    touchTarget === 'android' ? 'min-h-12' : touchTarget === 'touch' ? 'min-h-11' : undefined,
  )

  const rightPad = duo
    ? Math.max(66, insets.right + 52)
    : insets.right > 12
      ? insets.right
      : undefined
  const topPad = ipadTopClear
    ? insets.top + IPAD_TOP_TABS_CLEARANCE
    : safeTop
      ? Math.max(8, insets.top)
      : duo
        ? 8
        : undefined
  const hdrCls = cn(
    'box-border flex shrink-0 items-center justify-between gap-2 border-b border-border bg-background ps-4',
    isDesktopFlush
      ? 'h-12 py-0 pe-3'
      : cn(
          isAndroid ? 'min-h-16' : 'min-h-14',
          topPad !== undefined ? 'pb-2' : 'py-2',
          !duo && 'pe-3',
        ),
  )
  const hdrStyle =
    topPad !== undefined || rightPad !== undefined
      ? {
          ...(topPad !== undefined ? { paddingTop: topPad } : {}),
          ...(rightPad !== undefined ? { paddingRight: rightPad } : {}),
        }
      : undefined
  const subBarCls = cn(
    'box-border flex shrink-0 items-center justify-between gap-2 border-b border-border bg-background py-1 ps-4',
    !duo && 'pe-3',
  )
  const subBarStyle = rightPad !== undefined ? { paddingRight: rightPad } : undefined
  const scrollPad = duo
    ? { paddingRight: Math.max(54, insets.right + 44), boxSizing: 'border-box' as const }
    : undefined

  const [ui, setUi] = useState<Ui>({
    vp: 'desktop',
    theme: 'system',
    annotate: false,
    reload: 0,
    preview: null,
  })
  const viewingSecrets =
    ws.appSection === 'settings' &&
    Boolean(ws.activeApp) &&
    (ws.activeApp?.access ?? 'owner') === 'owner'
  const [mode, setMode] = useState<PreviewMode>(() =>
    ws.sandboxCanvas.running && !viewingSecrets ? 'canvas' : 'live',
  )
  const prevRunningRef = useRef(ws.sandboxCanvas.running)
  const lastInspectionSeqRef = useRef(ws.appInspectionSeq)
  const patch = (p: Partial<Ui>) => setUi((s) => ({ ...s, ...p }))
  const reload = () => setUi((s) => ({ ...s, reload: s.reload + 1 }))
  const switchPreviewMode = (next: PreviewMode) => {
    if (next === 'canvas' && viewingSecrets) {
      ws.resetAppSectionToDetails()
    }
    setMode(next)
  }

  useEffect(() => setUi((s) => ({ ...s, preview: null, annotate: false })), [ws.activeApp?.slug])
  useEffect(() => {
    if (ws.appInspectionSeq === lastInspectionSeqRef.current) return
    lastInspectionSeqRef.current = ws.appInspectionSeq
    setMode('live')
  }, [ws.appInspectionSeq])
  useEffect(() => {
    const prev = prevRunningRef.current
    prevRunningRef.current = ws.sandboxCanvas.running
    if (prev === ws.sandboxCanvas.running) return
    if (!ws.sandboxCanvas.running) {
      setMode('live')
    } else if (!viewingSecrets) {
      setMode('canvas')
    }
  }, [viewingSecrets, ws.sandboxCanvas.running])

  const slug = ws.selectedAppSlug
  const sharedId =
    !ws.isDemo &&
    !ws.appsLoading &&
    slug &&
    !ws.apps.some((a) => a._id === slug || a.slug.toLowerCase() === slug.toLowerCase())
      ? slug
      : null
  const closeBtn = onClose ? navIcon('Close preview', 'close', onClose, iconCls) : null

  const showCanvas = ws.sandboxCanvas.running && mode === 'canvas' && !sharedId && !viewingSecrets

  if (showCanvas) {
    const app = ws.activeApp
    const canvasAppSwitcher =
      app && ws.apps.length > 0 ? (
        <M.Root>
          <M.Trigger aria-label="Switch inspected app" className={appTrigCls}>
            <AppGlyphTile name={app.name} slug={app.slug} iconUrl={app.iconUrl} size={18} />
            <span className="truncate text-xs font-medium text-muted-foreground">{app.name}</span>
            <Glyph name="chevron-down" size={11} color="var(--muted-foreground)" />
          </M.Trigger>
          <M.Popup sideOffset={6} align="start" className={MENU_CLS.popup}>
            <M.RadioGroup
              value={app._id}
              onValueChange={(id) => {
                hapticSelection()
                ws.selectApp(id, false)
              }}
            >
              {radios(
                ws.apps.map((a) => [a._id, a.name] as const),
                true,
                menuItemCls,
              )}
            </M.RadioGroup>
          </M.Popup>
        </M.Root>
      ) : null

    const reloadCanvas = () => {
      hapticSelection()
      reload()
      void ws.refreshSandboxCanvas({ attach: true, force: true })
    }

    return (
      <section
        aria-label="Disposabl Canvas preview"
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      >
        <div className={hdrCls} style={hdrStyle}>
          <div className="flex min-w-0 items-center gap-2">
            {isNarrowHeader && app ? (
              <div className="flex min-w-0 items-center gap-1.5">
                {ws.sandboxCanvas.boardReady ? (
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 shrink-0 rounded-full bg-ds-emerald"
                  />
                ) : (
                  <DisposablInlineLoader />
                )}
                <span className="sr-only">
                  {ws.sandboxCanvas.boardReady ? 'Canvas live' : 'Canvas starting'}
                </span>
                {canvasAppSwitcher}
              </div>
            ) : (
              <>
                <span className="inline-flex min-w-0 items-center gap-2 text-[13.5px] font-semibold text-foreground">
                  {ws.sandboxCanvas.boardReady ? (
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 shrink-0 rounded-full bg-ds-emerald"
                    />
                  ) : (
                    <DisposablInlineLoader />
                  )}
                  <span className="truncate">Canvas</span>
                  {ws.sandboxCanvas.boardReady ? (
                    compact ? (
                      <span className="sr-only">Live</span>
                    ) : (
                      <span className="inline-flex shrink-0 items-center rounded-full border border-ds-border bg-ds-emerald-soft px-2 py-0.5 text-[11px] leading-tight font-medium text-ds-emerald">
                        Live
                      </span>
                    )
                  ) : (
                    <span className="shrink-0 text-xs font-normal text-muted-foreground">
                      Starting…
                    </span>
                  )}
                </span>
                {!isNarrowHeader ? canvasAppSwitcher : null}
              </>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {app ? (
              <ModeToggle mode={mode} onChange={switchPreviewMode} target={touchTarget} />
            ) : null}
            {isNarrowHeader ? (
              <M.Root>
                <M.Trigger aria-label="Canvas options" className={iconCls}>
                  <Glyph name="more" size={16} />
                </M.Trigger>
                <M.Popup align="end" sideOffset={6} className={MENU_CLS.popup}>
                  <M.Item className={menuItemCls} onClick={reloadCanvas}>
                    <M.ItemIcon ios={{ name: 'arrow.clockwise' }}>
                      <Glyph name="refresh" size={14} />
                    </M.ItemIcon>
                    <span>Reload Canvas</span>
                  </M.Item>
                  {ws.sandboxCanvas.studioUrl ? (
                    <M.Item
                      className={menuItemCls}
                      onClick={() => {
                        hapticSelection()
                        void openExternalUrl(ws.sandboxCanvas.studioUrl!)
                      }}
                    >
                      <M.ItemIcon ios={{ name: 'arrow.up.right.square' }}>
                        <Glyph name="external" size={14} />
                      </M.ItemIcon>
                      <span>Open Canvas in new tab</span>
                    </M.Item>
                  ) : null}
                </M.Popup>
              </M.Root>
            ) : (
              <>
                {navIcon('Reload Canvas', 'refresh', reloadCanvas, iconCls)}
                {ws.sandboxCanvas.studioUrl
                  ? navIcon(
                      'Open Canvas in new tab',
                      'external',
                      () => {
                        hapticSelection()
                        void openExternalUrl(ws.sandboxCanvas.studioUrl!)
                      },
                      iconCls,
                    )
                  : null}
              </>
            )}
            {closeBtn}
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <SandboxCanvasFrame
            url={ws.sandboxCanvas.studioUrl}
            appId={ws.sandboxCanvas.appId}
            boardReady={ws.sandboxCanvas.boardReady}
            boardStarting={ws.sandboxCanvas.boardStarting}
            reloadKey={ui.reload}
            onRetry={() => {
              hapticSelection()
              void ws.refreshSandboxCanvas({ attach: true, force: true })
            }}
          />
        </div>
      </section>
    )
  }

  if (sharedId)
    return (
      <section
        aria-label="Shared app"
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      >
        <div className={hdrCls} style={hdrStyle}>
          <span className="text-[13.5px] font-semibold text-foreground">Shared app</span>
          {closeBtn}
        </div>
        <Scroll style={SCROLL} contentStyle={scrollPad}>
          <SharedAppView appId={sharedId} embedded />
        </Scroll>
      </section>
    )

  if (!ws.activeApp)
    return (
      <section
        aria-label="Live preview"
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      >
        {closeBtn ? (
          <div className={hdrCls} style={hdrStyle}>
            <span className="text-[13.5px] font-semibold text-foreground">Preview</span>
            {closeBtn}
          </div>
        ) : null}
        <div className="flex flex-1 flex-col items-center justify-center gap-3.5 bg-muted p-8">
          <Glyph name="apps" size={24} color="var(--muted-foreground)" />
          <ActionBtn
            variant="default"
            icon="plus"
            className="px-4 text-[13px]"
            onClick={ws.startNewApp}
          >
            New app
          </ActionBtn>
        </div>
      </section>
    )

  const app = ws.activeApp
  const webDep = app.deployments.find((d) => d.platform === 'web')
  const prodLiveUrl = resolveAppLiveUrl(app)
  const stageUrl = ui.preview?.url ?? prodLiveUrl
  const isWeb = platform === 'web'
  const isDesktop = (isWeb && !compact) || platform === 'macos'
  const useLiveSubBar = isNarrowHeader && ws.sandboxCanvas.running
  const sendNote = (autoSend: boolean, msg: string, tone: 'success' | 'neutral') => (p: string) => {
    ws.launchPromptInChat(p, { autoSend })
    ws.showToast(msg, tone)
  }

  const liveAppSwitcher = (
    <M.Root>
      <M.Trigger
        aria-label="Switch inspected app"
        className={cn(appTrigCls, (useLiveSubBar || isDesktopFlush) && '-ms-2')}
      >
        <AppGlyphTile name={app.name} slug={app.slug} iconUrl={app.iconUrl} size={20} />
        <span className="truncate">{app.name}</span>
        <Glyph name="chevron-down" size={12} color="var(--muted-foreground)" />
      </M.Trigger>
      <M.Popup sideOffset={6} align="start" className={MENU_CLS.popup}>
        <M.RadioGroup
          value={app._id}
          onValueChange={(id) => {
            hapticSelection()
            ws.selectApp(id, false)
          }}
        >
          {radios(
            ws.apps.map((a) => [a._id, a.name] as const),
            true,
            menuItemCls,
          )}
        </M.RadioGroup>
      </M.Popup>
    </M.Root>
  )

  return (
    <section
      aria-label={`${app.name} live preview and releases`}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
    >
      <div className={hdrCls} style={hdrStyle}>
        <div className="flex min-w-0 items-center gap-2">
          {useLiveSubBar ? (
            <span className="truncate text-[13.5px] font-semibold text-foreground">Live</span>
          ) : (
            liveAppSwitcher
          )}
          {ui.preview?.label ? (
            <button
              type="button"
              aria-label="Reset preview to Production"
              onClick={() => patch({ preview: null })}
              className={prevPillCls}
            >
              <span className="truncate">{ui.preview.label}</span>
              <Glyph name="close" size={10} />
            </button>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {ws.sandboxCanvas.running && !useLiveSubBar ? (
            <ModeToggle
              mode={viewingSecrets ? 'live' : mode}
              onChange={switchPreviewMode}
              target={touchTarget}
            />
          ) : null}
          {isDesktop ? (
            <div
              role="group"
              aria-label="Preview size"
              className="me-0.5 inline-flex items-center gap-0.5 rounded-[10px] bg-secondary p-[3px]"
            >
              {(
                [
                  ['desktop', 'Desktop preview', 'laptop'],
                  ['mobile', 'Phone preview', 'phone'],
                ] as const
              ).map(([id, label, icon]) => (
                <button
                  key={id}
                  type="button"
                  aria-label={label}
                  aria-pressed={ui.vp === id}
                  onClick={() => {
                    hapticSelection()
                    patch({ vp: id })
                  }}
                  className={cn(
                    `${BTN} h-8 w-[34px] shrink-0 rounded-[7px]`,
                    ui.vp === id
                      ? 'bg-card text-foreground shadow-xs'
                      : 'bg-transparent text-muted-foreground hover:text-foreground',
                  )}
                >
                  <Glyph name={icon} size={14} />
                </button>
              ))}
            </div>
          ) : null}
          {useLiveSubBar ? (
            <M.Root>
              <M.Trigger aria-label="Preview options" className={iconCls}>
                <Glyph name="more" size={16} />
              </M.Trigger>
              <M.Popup align="end" sideOffset={6} className={MENU_CLS.popup}>
                <M.Item
                  className={menuItemCls}
                  onClick={() => {
                    hapticSelection()
                    reload()
                  }}
                >
                  <M.ItemIcon ios={{ name: 'arrow.clockwise' }}>
                    <Glyph name="refresh" size={14} />
                  </M.ItemIcon>
                  <span>Reload preview</span>
                </M.Item>
                {stageUrl ? (
                  <M.Item
                    className={menuItemCls}
                    onClick={() => {
                      hapticSelection()
                      void openExternalUrl(stageUrl)
                    }}
                  >
                    <M.ItemIcon ios={{ name: 'arrow.up.right.square' }}>
                      <Glyph name="external" size={14} />
                    </M.ItemIcon>
                    <span>Open live site</span>
                  </M.Item>
                ) : null}
              </M.Popup>
            </M.Root>
          ) : (
            <>
              {navIcon(
                'Reload preview',
                'refresh',
                () => {
                  hapticSelection()
                  reload()
                },
                iconCls,
              )}
              {isDesktop ? (
                <M.Root>
                  <M.Trigger
                    aria-label="Preview options"
                    className={cn(
                      iconCls,
                      ui.annotate && 'bg-brand/12 text-brand hover:bg-brand/15 hover:text-brand',
                    )}
                  >
                    <Glyph name="more" size={15} />
                  </M.Trigger>
                  <M.Popup align="end" sideOffset={6} className={MENU_CLS.popup}>
                    {isWeb
                      ? checkItem(
                          'Annotate preview',
                          'crosshair',
                          'scope',
                          ui.annotate,
                          (annotate) => patch({ annotate }),
                          menuItemCls,
                        )
                      : null}
                    {isWeb ? <M.Separator className={MENU_CLS.sep} /> : null}
                    <M.Group>
                      <M.GroupLabel className={MENU_CLS.label}>Appearance</M.GroupLabel>
                      <M.RadioGroup
                        value={ui.theme}
                        onValueChange={(n) => {
                          hapticSelection()
                          patch({ theme: n as PreviewAppearance })
                        }}
                      >
                        {radios(
                          [
                            ['system', 'System'],
                            ['light', 'Light'],
                            ['dark', 'Dark'],
                          ],
                          false,
                          menuItemCls,
                        )}
                      </M.RadioGroup>
                    </M.Group>
                    {stageUrl ? (
                      <>
                        <M.Separator className={MENU_CLS.sep} />
                        <M.Item
                          className={menuItemCls}
                          onClick={() => void openExternalUrl(stageUrl)}
                        >
                          <M.ItemIcon ios={{ name: 'arrow.up.right.square' }}>
                            <Glyph name="external" size={14} />
                          </M.ItemIcon>
                          <span>Open live site</span>
                        </M.Item>
                      </>
                    ) : null}
                  </M.Popup>
                </M.Root>
              ) : stageUrl ? (
                navIcon(
                  `Open ${app.name} live site`,
                  'external',
                  () => void openExternalUrl(stageUrl),
                  iconCls,
                )
              ) : null}
            </>
          )}
          {closeBtn}
        </div>
      </div>

      {useLiveSubBar ? (
        <div className={subBarCls} style={subBarStyle}>
          <div className="flex min-w-0 flex-1 items-center">{liveAppSwitcher}</div>
          <ModeToggle
            mode={viewingSecrets ? 'live' : mode}
            onChange={switchPreviewMode}
            target={touchTarget}
          />
        </div>
      ) : null}

      <AppSectionBar
        app={app}
        value={ws.appSection}
        onChange={(next) => ws.openAppSection(app, next)}
      />

      <Scroll key={ws.appSection} style={SCROLL} contentStyle={scrollPad}>
        {ws.appSection === 'settings' && (app.access ?? 'owner') === 'owner' ? (
          <AppSettingsWorkspace app={app} hideHeader />
        ) : ws.appSection === 'app-store' || ws.appSection === 'play-store' ? (
          <StorePreviewWorkspace
            app={app}
            store={ws.appSection === 'app-store' ? 'apple' : 'play'}
          />
        ) : (
          <>
            <LivePreview
              app={app}
              url={stageUrl}
              building={webDep?.status === 'building' || webDep?.status === 'pending'}
              viewportPreset={ui.vp}
              appearance={ui.theme}
              annotateMode={ui.annotate}
              chatActive={ws.chatActive}
              reloadKey={ui.reload}
              isDemo={ws.isDemo}
              compact={compact}
              flush
              onSendAnnotation={sendNote(true, 'Sent design annotation to Chat', 'success')}
              onDraftAnnotation={sendNote(false, 'Added annotation to Chat draft', 'neutral')}
              onExitAnnotate={() => patch({ annotate: false })}
              onReload={reload}
            />
            <AppDetailView
              app={app}
              embeddedInSplit
              selectedPreviewUrl={stageUrl ?? null}
              onSelectPreviewUrl={(u, l) =>
                patch({ preview: u ? { url: u, label: l ?? null } : null })
              }
            />
          </>
        )}
      </Scroll>
    </section>
  )
}
