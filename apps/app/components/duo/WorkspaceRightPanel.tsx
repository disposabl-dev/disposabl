import { platform, useSafeAreaInsets } from 'one'
import { Menu as M, Scroll } from 'one/ui'
import { useEffect, useState } from 'react'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import { cn } from '@disposabl/kit/client/ui/utils'
import { AppDetailView } from '../apps/AppDetailView'
import { LivePreview } from '../apps/LivePreview'
import type { PreviewAppearance, PreviewViewportPreset } from '../apps/previewAnnotation'
import { SharedAppView } from '../apps/SharedAppView'
import { AppGlyphTile } from '../design/Brand'
import { Glyph, type GlyphName } from '../design/Icons'
import { MENU_CLS } from '../design/PlatformSelector'
import { AppSettingsWorkspace } from '../settings/AppSettingsModal'
import { AppSectionBar } from '../shell/NavChrome'
import { useWorkspace } from '../shell/WorkspaceContext'
import { Button } from '@disposabl/kit/client/ui'
const BTN =
  'inline-flex cursor-pointer items-center justify-center border-0 select-none transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none'
const S = {
  icon: `${BTN} h-9 w-9 min-h-9 min-w-9 shrink-0 rounded-lg bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground active:opacity-80`,
  switcher: `${BTN} min-h-9 min-w-0 shrink gap-2 rounded-lg bg-transparent px-2 text-[13.5px] font-semibold text-foreground hover:bg-accent active:opacity-80`,
  reset: `${BTN} min-h-8 max-w-[148px] shrink gap-1.5 rounded-lg bg-secondary px-2.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground active:opacity-80`,
  vp: `${BTN} h-8 w-[34px] shrink-0 rounded-[7px]`,
  hdr: 'box-border flex min-h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-background pb-1.5 ps-3.5',
  pane: 'flex min-h-0 min-w-0 flex-1 flex-col bg-background',
}
const SCROLL_STYLE = { flex: 1, minHeight: 0 } as const
const VIEWPORTS = [
  ['desktop', 'Desktop preview', 'laptop'],
  ['mobile', 'Phone preview', 'phone'],
] as const
const APPEARANCES = [
  ['system', 'System'],
  ['light', 'Light'],
  ['dark', 'Dark'],
] as const

const IconBtn = (p: { label: string; icon: GlyphName; onClick: () => void }) => (
  <button type="button" className={S.icon} aria-label={p.label} onClick={p.onClick}>
    <Glyph name={p.icon} size={15} />
  </button>
)
const radios = (items: ReadonlyArray<readonly [string, string]>, close: boolean) =>
  items.map(([id, label]) => (
    <M.RadioItem key={id} value={id} closeOnClick={close} className={MENU_CLS.item}>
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
) => (
  <M.CheckboxItem
    className={MENU_CLS.item}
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
  canvas: boolean
  reload: number
  preview: { url: string; label: string | null } | null
}
const INIT: Ui = {
  vp: 'desktop',
  theme: 'system',
  annotate: false,
  canvas: false,
  reload: 0,
  preview: null,
}

export function WorkspaceRightPanel({
  onClose,
  compact = false,
  safeTop = false,
}: {
  onClose?: () => void
  compact?: boolean
  safeTop?: boolean
}) {
  const ws = useWorkspace()
  const insets =
    typeof useSafeAreaInsets === 'function'
      ? useSafeAreaInsets()
      : { top: 0, right: 0, bottom: 0, left: 0 }
  const duo = platform === 'ios' && insets.right >= 12
  const hdrStyle = {
    paddingTop: Math.max(6, safeTop ? insets.top : insets.top > 0 && duo ? 8 : 6),
    paddingRight: duo ? Math.max(66, insets.right + 52) : Math.max(12, insets.right),
  }
  const scrollPad = duo
    ? { paddingRight: Math.max(54, insets.right + 44), boxSizing: 'border-box' as const }
    : undefined

  const [ui, setUi] = useState<Ui>(INIT)
  const patch = (p: Partial<Ui>) => setUi((s) => ({ ...s, ...p }))
  const reload = () => setUi((s) => ({ ...s, reload: s.reload + 1 }))

  useEffect(() => {
    setUi((s) => ({ ...s, preview: null, annotate: false }))
  }, [ws.activeApp?.slug])
  useEffect(() => {
    if (!ws.chatActive && ui.canvas) setUi((s) => ({ ...s, canvas: false }))
  }, [ws.chatActive, ui.canvas])

  const slug = ws.selectedAppSlug
  const sharedId =
    !ws.isDemo &&
    !ws.appsLoading &&
    slug &&
    !ws.apps.some((a) => a._id === slug || a.slug.toLowerCase() === slug.toLowerCase())
      ? slug
      : null
  const closeBtn = onClose ? (
    <IconBtn label="Close split view" icon="close" onClick={onClose} />
  ) : null

  if (sharedId) {
    return (
      <section aria-label="Shared app" className={S.pane}>
        <div className={S.hdr} style={hdrStyle}>
          <span className="text-[13.5px] font-semibold text-foreground">Shared app</span>
          {closeBtn}
        </div>
        <Scroll style={SCROLL_STYLE} contentStyle={scrollPad}>
          <SharedAppView appId={sharedId} embedded />
        </Scroll>
      </section>
    )
  }
  if (!ws.activeApp) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3.5 bg-muted p-8">
        <Glyph name="apps" size={24} color="var(--muted-foreground)" />
        <Button size="sm" className="min-h-11 px-4 text-[13px] sm:min-h-9" onClick={ws.startNewApp}>
          <Glyph name="plus" size={14} />
          <span>New app</span>
        </Button>
      </div>
    )
  }

  const app = ws.activeApp
  const webDep = app.deployments.find((d) => d.platform === 'web')
  const stageUrl = ui.preview?.url ?? webDep?.url
  const isWeb = platform === 'web'
  const isDesktop = isWeb || platform === 'macos'
  const sendNote = (autoSend: boolean, msg: string, tone: 'success' | 'neutral') => (p: string) => {
    ws.launchPromptInChat(p, { autoSend })
    ws.showToast(msg, tone)
  }
  const optCls = cn(
    S.icon,
    (ui.annotate || ui.canvas) && 'bg-brand/12 text-brand hover:bg-brand/15 hover:text-brand',
  )
  const appOpts = ws.apps.map((a) => [a._id, a.name] as const)
  const lp = {
    app,
    url: stageUrl,
    building: webDep?.status === 'building' || webDep?.status === 'pending',
    viewportPreset: ui.vp,
    appearance: ui.theme,
    annotateMode: ui.annotate,
    canvasMode: ui.canvas,
    chatActive: ws.chatActive,
    reloadKey: ui.reload,
    isDemo: ws.isDemo,
    compact,
    flush: true,
    onSendAnnotation: sendNote(true, 'Sent design annotation to Chat', 'success'),
    onDraftAnnotation: sendNote(false, 'Added annotation to Chat draft', 'neutral'),
    onExitAnnotate: () => patch({ annotate: false }),
    onReload: reload,
    onExitCanvas: () => patch({ canvas: false }),
  }

  return (
    <section aria-label={`${app.name} live preview and releases`} className={S.pane}>
      <div className={S.hdr} style={hdrStyle}>
        <div className="flex min-w-0 items-center gap-2">
          <M.Root>
            <M.Trigger aria-label="Switch inspected app" className={S.switcher}>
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
                {radios(appOpts, true)}
              </M.RadioGroup>
            </M.Popup>
          </M.Root>
          {ui.preview?.label ? (
            <button
              type="button"
              aria-label="Reset preview to Production"
              onClick={() => patch({ preview: null })}
              className={S.reset}
            >
              <span className="truncate">{ui.preview.label}</span>
              <Glyph name="close" size={10} />
            </button>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isDesktop && !ui.canvas ? (
            <div
              role="group"
              aria-label="Preview size"
              className="me-0.5 inline-flex items-center gap-0.5 rounded-[10px] bg-secondary p-[3px]"
            >
              {VIEWPORTS.map(([id, label, icon]) => (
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
                    S.vp,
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
          <IconBtn
            label="Reload preview"
            icon="refresh"
            onClick={() => {
              hapticSelection()
              reload()
            }}
          />
          {isDesktop ? (
            <M.Root>
              <M.Trigger aria-label="Preview options" className={optCls}>
                <Glyph name="more" size={15} />
              </M.Trigger>
              <M.Popup align="end" sideOffset={6} className={MENU_CLS.popup}>
                {isWeb && !ui.canvas
                  ? checkItem('Annotate preview', 'crosshair', 'scope', ui.annotate, (annotate) =>
                      patch({ annotate }),
                    )
                  : null}
                {isWeb && ws.chatActive
                  ? checkItem('Show live devices', 'phone', 'iphone', ui.canvas, (canvas) =>
                      patch({ canvas, ...(canvas ? { annotate: false } : null) }),
                    )
                  : null}
                {!ui.canvas ? (
                  <>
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
                        {radios(APPEARANCES, false)}
                      </M.RadioGroup>
                    </M.Group>
                  </>
                ) : null}
                {stageUrl ? (
                  <>
                    <M.Separator className={MENU_CLS.sep} />
                    <M.Item
                      className={MENU_CLS.item}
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
            <IconBtn
              label={`Open ${app.name} live site`}
              icon="external"
              onClick={() => void openExternalUrl(stageUrl)}
            />
          ) : null}
          {closeBtn}
        </div>
      </div>

      <AppSectionBar
        app={app}
        value={ws.appSection}
        onChange={(next) => ws.openAppSection(app, next)}
      />

      <Scroll key={ws.appSection} style={SCROLL_STYLE} contentStyle={scrollPad}>
        {ws.appSection === 'settings' && (app.access ?? 'owner') === 'owner' ? (
          <AppSettingsWorkspace app={app} hideHeader />
        ) : (
          <>
            <LivePreview {...lp} />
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
