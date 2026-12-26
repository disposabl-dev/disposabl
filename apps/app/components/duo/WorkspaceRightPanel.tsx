import { platform, useSafeAreaInsets } from 'one'
import { Menu, Scroll } from 'one/ui'
import { useEffect, useState } from 'react'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import { AppDetailView } from '../apps/AppDetailView'
import { PublishingWorkspace } from '../apps/PublishingWorkspace'
import { LivePreview } from '../apps/LivePreview'
import { SharedAppView } from '../apps/SharedAppView'
import type { PreviewAppearance, PreviewViewportPreset } from '../apps/previewAnnotation'
import { AppGlyphTile } from '../design/Brand'
import { Glyph } from '../design/Icons'
import { AppSettingsWorkspace } from '../settings/AppSettingsModal'
import { AppSectionBar } from '../shell/NavChrome'
import { useWorkspace } from '../shell/WorkspaceContext'

export function WorkspaceRightPanel({
  onClose,
  compact = false,
  safeTop = false,
}: {
  onClose?: () => void
  compact?: boolean
  safeTop?: boolean
}) {
  const {
    apps,
    appsLoading,
    activeApp,
    selectedAppSlug,
    selectApp,
    appSection,
    openAppSection,
    isDemo,
    chatActive,
    startNewApp,
    closePublishSheet,
    launchPromptInChat,
    showToast,
  } = useWorkspace()
  const insets =
    typeof useSafeAreaInsets === 'function'
      ? useSafeAreaInsets()
      : { top: 0, right: 0, bottom: 0, left: 0 }
  // Respect iPhone Duo right-edge vertical status bar, camera cutout, and floating tab rail.
  const isDuoNative = platform === 'ios' && insets.right >= 12
  const trailingInset = isDuoNative ? Math.max(66, insets.right + 52) : Math.max(12, insets.right)

  const [viewportPreset, setViewportPreset] = useState<PreviewViewportPreset>('desktop')
  const [appearance, setAppearance] = useState<PreviewAppearance>('system')
  const [annotateMode, setAnnotateMode] = useState(false)
  const [canvasMode, setCanvasMode] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [selectedPreview, setSelectedPreview] = useState<{
    url: string
    label: string | null
  } | null>(null)

  useEffect(() => {
    setSelectedPreview(null)
    setAnnotateMode(false)
  }, [activeApp?.slug])

  useEffect(() => {
    if (!chatActive && canvasMode) setCanvasMode(false)
  }, [chatActive, canvasMode])

  const viewingSharedAppId =
    !isDemo &&
    !appsLoading &&
    selectedAppSlug &&
    !apps.some(
      (a) => a._id === selectedAppSlug || a.slug.toLowerCase() === selectedAppSlug.toLowerCase(),
    )
      ? selectedAppSlug
      : null

  if (viewingSharedAppId) {
    return (
      <section
        aria-label="Shared app"
        style={{
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          backgroundColor: 'var(--ds-bg)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            minHeight: 48,
            paddingTop: safeTop
              ? Math.max(6, insets.top)
              : Math.max(6, insets.top > 0 && isDuoNative ? 8 : 6),
            paddingBottom: 6,
            paddingLeft: 14,
            paddingRight: trailingInset,
            borderBottom: '1px solid var(--ds-border)',
            backgroundColor: 'var(--ds-bg)',
          }}
        >
          <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--ds-ink)' }}>
            Shared app
          </span>
          {onClose ? (
            <button
              type="button"
              className="ds-btn ds-ghost-icon"
              aria-label="Close split view"
              onClick={onClose}
              style={{ width: 36, height: 36, minWidth: 36, minHeight: 36 }}
            >
              <Glyph name="close" size={15} />
            </button>
          ) : null}
        </div>
        <Scroll
          style={{ flex: 1, minHeight: 0 }}
          contentStyle={{
            paddingRight: isDuoNative ? Math.max(54, insets.right + 44) : 0,
            boxSizing: 'border-box',
          }}
        >
          <SharedAppView appId={viewingSharedAppId} embedded />
        </Scroll>
      </section>
    )
  }

  if (!activeApp) {
    return (
      <div
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 32,
          gap: 14,
          backgroundColor: 'var(--ds-canvas)',
        }}
      >
        <Glyph name="apps" size={24} color="var(--ds-ink-muted)" />
        <button type="button" className="ds-btn ds-primary-pill" onClick={startNewApp}>
          <Glyph name="plus" size={14} />
          <span>New app</span>
        </button>
      </div>
    )
  }

  const webDep = activeApp.deployments.find((d) => d.platform === 'web')
  const stageUrl = selectedPreview?.url ?? webDep?.url
  const stageLabel = selectedPreview?.label ?? null
  const isWeb = platform === 'web'
  const isDesktop = platform === 'web' || platform === 'macos'

  return (
    <section
      aria-label={`${activeApp.name} live preview and releases`}
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: 'var(--ds-bg)',
      }}
    >
      {/* Calm 48px Preview Toolbar: <= 5 clear controls (Switcher · Viewport · Reload · Open · Close) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          minHeight: 48,
          paddingTop: safeTop
            ? Math.max(6, insets.top)
            : Math.max(6, insets.top > 0 && isDuoNative ? 8 : 6),
          paddingBottom: 6,
          paddingLeft: 14,
          paddingRight: trailingInset,
          borderBottom: '1px solid var(--ds-border)',
          backgroundColor: 'var(--ds-bg)',
          flexShrink: 0,
          boxSizing: 'border-box',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <Menu.Root>
            <Menu.Trigger
              className="ds-btn"
              aria-label="Switch inspected app"
              style={{
                minHeight: 36,
                padding: '0 8px',
                borderRadius: 8,
                color: 'var(--ds-ink)',
                fontSize: 13.5,
                fontWeight: 600,
                gap: 8,
                minWidth: 0,
              }}
            >
              <AppGlyphTile
                name={activeApp.name}
                slug={activeApp.slug}
                iconUrl={activeApp.iconUrl}
                size={20}
              />
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {activeApp.name}
              </span>
              <Glyph name="chevron-down" size={12} color="var(--ds-ink-muted)" />
            </Menu.Trigger>
            <Menu.Popup sideOffset={6} align="start" className="ds-menu-popup">
              <Menu.RadioGroup
                value={activeApp._id}
                onValueChange={(appId) => {
                  hapticSelection()
                  selectApp(appId, false)
                }}
              >
                {apps.map((app) => (
                  <Menu.RadioItem
                    key={app._id}
                    value={app._id}
                    closeOnClick
                    className="ds-menu-item"
                  >
                    <span style={{ flex: 1 }}>{app.name}</span>
                    <Menu.RadioItemIndicator>
                      <Glyph name="check" size={13} color="var(--ds-ink)" />
                    </Menu.RadioItemIndicator>
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </Menu.Popup>
          </Menu.Root>

          {stageLabel ? (
            <button
              type="button"
              className="ds-btn"
              aria-label="Reset preview to Production"
              onClick={() => setSelectedPreview(null)}
              style={{
                minHeight: 32,
                padding: '0 9px',
                borderRadius: 8,
                backgroundColor: 'var(--ds-surface-2)',
                color: 'var(--ds-ink-secondary)',
                fontSize: 12,
                fontWeight: 500,
                gap: 5,
                maxWidth: 148,
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {stageLabel}
              </span>
              <Glyph name="close" size={10} />
            </button>
          ) : null}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          {isDesktop && !canvasMode ? (
            <div
              role="group"
              aria-label="Preview size"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
                padding: 3,
                borderRadius: 10,
                backgroundColor: 'var(--ds-surface-2)',
                marginRight: 2,
              }}
            >
              {(
                [
                  { id: 'desktop', label: 'Desktop preview', icon: 'laptop' as const },
                  { id: 'mobile', label: 'Phone preview', icon: 'phone' as const },
                ] as const
              ).map((opt) => {
                const active = viewportPreset === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className="ds-btn"
                    aria-label={opt.label}
                    aria-pressed={active}
                    onClick={() => {
                      hapticSelection()
                      setViewportPreset(opt.id)
                    }}
                    style={{
                      width: 34,
                      height: 32,
                      borderRadius: 7,
                      backgroundColor: active ? 'var(--ds-surface)' : 'transparent',
                      color: active ? 'var(--ds-ink)' : 'var(--ds-ink-muted)',
                      boxShadow: active ? 'var(--ds-shadow-sm)' : 'none',
                    }}
                  >
                    <Glyph name={opt.icon} size={14} />
                  </button>
                )
              })}
            </div>
          ) : null}

          <button
            type="button"
            className="ds-btn ds-ghost-icon"
            aria-label="Reload preview"
            onClick={() => {
              hapticSelection()
              setReloadKey((k) => k + 1)
            }}
            style={{ width: 36, height: 36, minWidth: 36, minHeight: 36 }}
          >
            <Glyph name="refresh" size={15} />
          </button>

          {isDesktop ? (
            <Menu.Root>
              <Menu.Trigger
                className="ds-btn ds-ghost-icon"
                aria-label="Preview options"
                style={{
                  width: 36,
                  height: 36,
                  minWidth: 36,
                  minHeight: 36,
                  color: annotateMode || canvasMode ? 'var(--ds-coral)' : undefined,
                  backgroundColor: annotateMode || canvasMode ? 'var(--ds-coral-soft)' : undefined,
                }}
              >
                <Glyph name="more" size={15} />
              </Menu.Trigger>
              <Menu.Popup align="end" sideOffset={6} className="ds-menu-popup">
                {isWeb && !canvasMode ? (
                  <Menu.CheckboxItem
                    className="ds-menu-item"
                    checked={annotateMode}
                    closeOnClick
                    onCheckedChange={(checked) => {
                      hapticSelection()
                      setAnnotateMode(checked)
                    }}
                  >
                    <Menu.ItemIcon ios={{ name: 'scope' }}>
                      <Glyph name="crosshair" size={14} />
                    </Menu.ItemIcon>
                    <span style={{ flex: 1 }}>Annotate preview</span>
                    <Menu.CheckboxItemIndicator>
                      <Glyph name="check" size={13} color="var(--ds-coral)" />
                    </Menu.CheckboxItemIndicator>
                  </Menu.CheckboxItem>
                ) : null}
                {isWeb && chatActive ? (
                  <Menu.CheckboxItem
                    className="ds-menu-item"
                    checked={canvasMode}
                    closeOnClick
                    onCheckedChange={(checked) => {
                      hapticSelection()
                      if (checked) setAnnotateMode(false)
                      setCanvasMode(checked)
                    }}
                  >
                    <Menu.ItemIcon ios={{ name: 'iphone' }}>
                      <Glyph name="phone" size={14} />
                    </Menu.ItemIcon>
                    <span style={{ flex: 1 }}>Show live devices</span>
                    <Menu.CheckboxItemIndicator>
                      <Glyph name="check" size={13} color="var(--ds-coral)" />
                    </Menu.CheckboxItemIndicator>
                  </Menu.CheckboxItem>
                ) : null}
                {!canvasMode ? (
                  <>
                    {isWeb ? <Menu.Separator className="ds-menu-sep" /> : null}
                    <Menu.Group>
                      <Menu.GroupLabel className="ds-menu-group-label">Appearance</Menu.GroupLabel>
                      <Menu.RadioGroup
                        value={appearance}
                        onValueChange={(next) => {
                          hapticSelection()
                          setAppearance(next as PreviewAppearance)
                        }}
                      >
                        {(
                          [
                            { id: 'system', label: 'System' },
                            { id: 'light', label: 'Light' },
                            { id: 'dark', label: 'Dark' },
                          ] as const
                        ).map((opt) => (
                          <Menu.RadioItem
                            key={opt.id}
                            value={opt.id}
                            closeOnClick={false}
                            className="ds-menu-item"
                          >
                            <span style={{ flex: 1 }}>{opt.label}</span>
                            <Menu.RadioItemIndicator>
                              <Glyph name="check" size={13} color="var(--ds-ink)" />
                            </Menu.RadioItemIndicator>
                          </Menu.RadioItem>
                        ))}
                      </Menu.RadioGroup>
                    </Menu.Group>
                  </>
                ) : null}
                {stageUrl ? (
                  <>
                    <Menu.Separator
                      style={{ height: 1, margin: '4px 6px', backgroundColor: 'var(--ds-border)' }}
                    />
                    <Menu.Item
                      className="ds-menu-item"
                      onClick={() => void openExternalUrl(stageUrl)}
                    >
                      <Menu.ItemIcon ios={{ name: 'arrow.up.right.square' }}>
                        <Glyph name="external" size={14} />
                      </Menu.ItemIcon>
                      <span>Open live site</span>
                    </Menu.Item>
                  </>
                ) : null}
              </Menu.Popup>
            </Menu.Root>
          ) : stageUrl ? (
            <button
              type="button"
              className="ds-btn ds-ghost-icon"
              aria-label={`Open ${activeApp.name} live site`}
              onClick={() => void openExternalUrl(stageUrl)}
              style={{ width: 36, height: 36, minWidth: 36, minHeight: 36 }}
            >
              <Glyph name="external" size={15} />
            </button>
          ) : null}

          {onClose ? (
            <button
              type="button"
              className="ds-btn ds-ghost-icon"
              aria-label="Close split view"
              onClick={onClose}
              style={{ width: 36, height: 36, minWidth: 36, minHeight: 36 }}
            >
              <Glyph name="close" size={15} />
            </button>
          ) : null}
        </div>
      </div>

      {/* Clean Details · Secrets · Publishing section bar inside right pane */}
      <AppSectionBar
        app={activeApp}
        value={appSection}
        onChange={(next) => openAppSection(activeApp, next)}
      />

      {appSection === 'publish' && (activeApp.access ?? 'owner') === 'owner' && !activeApp.isV2 ? (
        <PublishingWorkspace app={activeApp} hideHeader onBack={closePublishSheet} />
      ) : appSection === 'settings' && (activeApp.access ?? 'owner') === 'owner' ? (
        <Scroll
          style={{ flex: 1, minHeight: 0 }}
          contentStyle={{
            paddingRight: isDuoNative ? Math.max(54, insets.right + 44) : 0,
            boxSizing: 'border-box',
          }}
        >
          <AppSettingsWorkspace app={activeApp} hideHeader />
        </Scroll>
      ) : (
        /* Live Web Preview Stage + Unified Releases & Previews List */
        <Scroll
          style={{ flex: 1, minHeight: 0 }}
          contentStyle={{
            paddingRight: isDuoNative ? Math.max(54, insets.right + 44) : 0,
            boxSizing: 'border-box',
          }}
        >
          <LivePreview
            app={activeApp}
            url={stageUrl}
            building={webDep?.status === 'building' || webDep?.status === 'pending'}
            viewportPreset={viewportPreset}
            appearance={appearance}
            annotateMode={annotateMode}
            onSendAnnotation={(prompt) => {
              launchPromptInChat(prompt, { autoSend: true })
              showToast('Sent design annotation to Chat', 'success')
            }}
            onDraftAnnotation={(prompt) => {
              launchPromptInChat(prompt, { autoSend: false })
              showToast('Added annotation to Chat draft', 'neutral')
            }}
            onExitAnnotate={() => setAnnotateMode(false)}
            canvasMode={canvasMode}
            chatActive={chatActive}
            reloadKey={reloadKey}
            onReload={() => setReloadKey((k) => k + 1)}
            onExitCanvas={() => setCanvasMode(false)}
            isDemo={isDemo}
            compact={compact}
            flush
          />
          <AppDetailView
            app={activeApp}
            embeddedInSplit
            selectedPreviewUrl={stageUrl ?? null}
            onSelectPreviewUrl={(url, label) =>
              setSelectedPreview(url ? { url, label: label ?? null } : null)
            }
          />
        </Scroll>
      )}
    </section>
  )
}
