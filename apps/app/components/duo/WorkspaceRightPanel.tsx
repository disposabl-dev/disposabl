import { platform, useSafeAreaInsets } from 'one'
import { Menu } from 'one/ui'
import { useEffect, useState } from 'react'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import { AppDetailView } from '../apps/AppDetailView'
import { LivePreview } from '../apps/LivePreview'
import { AppGlyphTile, DisposablInlineLoader } from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'

export function WorkspaceRightPanel({
  onClose,
  compact = false,
}: {
  onClose?: () => void
  compact?: boolean
}) {
  const { apps, activeApp, selectApp, isDemo, chatActive, setNewAppOpen } = useWorkspace()
  const insets =
    typeof useSafeAreaInsets === 'function'
      ? useSafeAreaInsets()
      : { top: 0, right: 0, bottom: 0, left: 0 }
  // Respect iPhone Duo right-edge vertical status bar, camera cutout, and floating tab rail.
  const isDuoNative = platform === 'ios' && insets.right >= 12
  const trailingInset = isDuoNative ? Math.max(66, insets.right + 52) : Math.max(12, insets.right)

  const [mobileFrame, setMobileFrame] = useState(false)
  const [canvasMode, setCanvasMode] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [selectedPreview, setSelectedPreview] = useState<{
    url: string
    label: string | null
  } | null>(null)

  useEffect(() => {
    setSelectedPreview(null)
  }, [activeApp?.slug])

  // Automatically return to Web preview when the sandbox stops running.
  useEffect(() => {
    if (!chatActive && canvasMode) setCanvasMode(false)
  }, [chatActive, canvasMode])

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
        <button
          type="button"
          className="ds-btn ds-primary-pill"
          onClick={() => setNewAppOpen(true)}
        >
          <Glyph name="plus" size={14} />
          <span>New App</span>
        </button>
      </div>
    )
  }

  const webDep = activeApp.deployments.find((d) => d.platform === 'web')
  const stageUrl = selectedPreview?.url ?? webDep?.url
  const stageLabel = selectedPreview?.label ?? null
  const isDesktopWeb = platform === 'web' || platform === 'macos'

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
      {/* Slim 42px Disposabl Preview Toolbar (Web by default; 10-Device Canvas only while sandbox is live) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          minHeight: 42,
          paddingTop: Math.max(4, insets.top > 0 && isDuoNative ? 8 : 4),
          paddingBottom: 4,
          paddingLeft: 14,
          paddingRight: trailingInset,
          borderBottom: '1px solid var(--ds-border)',
          backgroundColor: 'var(--ds-canvas)',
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
                minHeight: 28,
                padding: '0 8px',
                borderRadius: 7,
                color: 'var(--ds-ink)',
                fontSize: 13,
                fontWeight: 620,
                gap: 7,
                minWidth: 0,
              }}
            >
              <AppGlyphTile name={activeApp.name} slug={activeApp.slug} size={18} />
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
            <Menu.Popup
              sideOffset={6}
              align="start"
              style={{
                minWidth: 200,
                padding: 5,
                borderRadius: 12,
                backgroundColor: 'var(--ds-elevated)',
                border: '1px solid var(--ds-border-strong)',
                boxShadow: '0 12px 32px rgba(0,0,0,0.24)',
                zIndex: 70,
              }}
            >
              {apps.map((app) => (
                <Menu.Item
                  key={app._id}
                  onClick={() => {
                    hapticSelection()
                    selectApp(app.slug, false)
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '7px 10px',
                    borderRadius: 8,
                    fontSize: 13,
                    fontWeight: app.slug === activeApp.slug ? 640 : 500,
                    color: 'var(--ds-ink)',
                  }}
                >
                  <span>{app.name}</span>
                  {app.slug === activeApp.slug ? (
                    <Glyph name="check" size={13} color="var(--ds-ink)" />
                  ) : null}
                </Menu.Item>
              ))}
            </Menu.Popup>
          </Menu.Root>

          {stageLabel ? (
            <button
              type="button"
              className="ds-btn"
              aria-label="Reset preview to Production"
              onClick={() => setSelectedPreview(null)}
              style={{
                height: 22,
                padding: '0 7px',
                borderRadius: 6,
                backgroundColor: 'var(--ds-surface-2)',
                border: '1px solid var(--ds-border)',
                color: 'var(--ds-ink-secondary)',
                fontSize: 11,
                fontFamily: 'var(--app-font-mono)',
                fontWeight: 550,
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
          {/* Live 10-Device Peach Canvas switcher ONLY when the Boat sandbox (chatActive) is running */}
          {isDesktopWeb && chatActive ? (
            <div
              role="group"
              aria-label="Sandbox preview mode"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
                padding: 2,
                borderRadius: 8,
                backgroundColor: 'var(--ds-surface-2)',
                border: '1px solid var(--ds-border)',
                marginRight: 4,
              }}
            >
              <button
                type="button"
                className="ds-btn"
                aria-pressed={!canvasMode}
                onClick={() => {
                  hapticSelection()
                  setCanvasMode(false)
                }}
                style={{
                  height: 22,
                  padding: '0 8px',
                  borderRadius: 6,
                  gap: 5,
                  backgroundColor: !canvasMode ? 'var(--ds-surface)' : 'transparent',
                  color: !canvasMode ? 'var(--ds-ink)' : 'var(--ds-ink-muted)',
                  fontSize: 11,
                  fontWeight: !canvasMode ? 620 : 520,
                }}
              >
                <PlatformIcon platform="web" size={12} />
                <span>Web</span>
              </button>
              <button
                type="button"
                className="ds-btn"
                aria-pressed={canvasMode}
                onClick={() => {
                  hapticSelection()
                  setCanvasMode(true)
                }}
                style={{
                  height: 22,
                  padding: '0 8px',
                  borderRadius: 6,
                  gap: 5,
                  backgroundColor: canvasMode ? 'var(--ds-surface)' : 'transparent',
                  color: canvasMode ? 'var(--ds-ink)' : 'var(--ds-ink-muted)',
                  fontSize: 11,
                  fontWeight: canvasMode ? 620 : 520,
                }}
              >
                <DisposablInlineLoader />
                <span>Canvas</span>
              </button>
            </div>
          ) : null}

          {/* Responsive Web Width Toggle (Desktop / Mobile Web) */}
          {isDesktopWeb && !canvasMode ? (
            <button
              type="button"
              className="ds-btn ds-ghost-icon"
              aria-label={
                mobileFrame ? 'Switch to full width web preview' : 'Switch to 390px web preview'
              }
              onClick={() => {
                hapticSelection()
                setMobileFrame((v) => !v)
              }}
              style={{
                width: 28,
                height: 28,
                minWidth: 28,
                minHeight: 28,
                ...(mobileFrame
                  ? { backgroundColor: 'var(--ds-selected)', color: 'var(--ds-ink)' }
                  : null),
              }}
            >
              <Glyph name={mobileFrame ? 'laptop' : 'phone'} size={14} />
            </button>
          ) : null}

          <button
            type="button"
            className="ds-btn ds-ghost-icon"
            aria-label="Reload preview"
            onClick={() => {
              hapticSelection()
              setReloadKey((k) => k + 1)
            }}
            style={{ width: 28, height: 28, minWidth: 28, minHeight: 28 }}
          >
            <Glyph name="refresh" size={13.5} />
          </button>

          {stageUrl ? (
            <button
              type="button"
              className="ds-btn ds-ghost-icon"
              aria-label={`Open ${activeApp.name} live site`}
              onClick={() => void openExternalUrl(stageUrl)}
              style={{ width: 28, height: 28, minWidth: 28, minHeight: 28 }}
            >
              <Glyph name="external" size={13.5} />
            </button>
          ) : null}

          {onClose ? (
            <button
              type="button"
              className="ds-btn ds-ghost-icon"
              aria-label="Close split view"
              onClick={onClose}
              style={{ width: 28, height: 28, minWidth: 28, minHeight: 28 }}
            >
              <Glyph name="close" size={14} />
            </button>
          ) : null}
        </div>
      </div>

      {/* Live Web Preview Stage + Unified Releases & Previews List */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          paddingRight: isDuoNative ? Math.max(54, insets.right + 44) : 0,
          boxSizing: 'border-box',
        }}
      >
        <LivePreview
          app={activeApp}
          url={stageUrl}
          building={webDep?.status === 'building' || webDep?.status === 'pending'}
          mobileFrame={mobileFrame}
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
      </div>
    </section>
  )
}
