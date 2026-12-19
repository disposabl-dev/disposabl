import './theme.css'
import * as UI from 'one/ui'
import { useMemo, type ReactNode } from 'react'
import { NewAppModal } from './apps/InstallModals'
import { AppsListScreen } from './apps/AppsListScreen'
import { ChatScreen } from './chat/ChatScreen'
import { Glyph } from './design/Icons'
import { DuoContainer } from './duo/DuoContainer'
import { DuoRootProvider } from './duo/DuoRootProvider'
import { WorkspaceRightPanel } from './duo/WorkspaceRightPanel'
import { useDuoLayout, useWidthAtLeast, type DuoLayoutState } from './duo/useDuoLayout'
import { GUIDE_STORIES } from './guides/catalog'
import { GuidesScreen } from './guides/GuidesScreen'
import { StoryPlayer } from './guides/StoryPlayer'
import { HomeScreen } from './home/HomeScreen'
import { DesktopRail, MobileBottomDock, TopChromeBar } from './shell/NavChrome'
import { WorkspaceProvider, useWorkspace } from './shell/WorkspaceContext'

function WorkspaceShell({ duo }: { duo: DuoLayoutState }) {
  const {
    activeTab,
    selectedAppSlug,
    selectApp,
    apps,
    connections,
    watchedGuides,
    activeStoryId,
    previewSheetOpen,
    setPreviewSheetOpen,
    toast,
  } = useWorkspace()

  const isWide = useWidthAtLeast(768)
  const showDesktopRail = isWide && !duo.isPhysicalDuo

  const unreadGuidesCount = useMemo(
    () =>
      GUIDE_STORIES.filter(
        (g) => !watchedGuides.includes(g.id) && !g.isCompleted(apps, connections),
      ).length,
    [apps, connections, watchedGuides],
  )

  const selectedApp = useMemo(
    () => (selectedAppSlug ? (apps.find((a) => a.slug === selectedAppSlug) ?? null) : null),
    [apps, selectedAppSlug],
  )

  const showDetailBack = !duo.isSplit && activeTab === 'apps' && Boolean(selectedApp)

  const topTitle = duo.isSplit
    ? 'Disposabl'
    : showDetailBack && selectedApp
      ? selectedApp.name
      : activeTab === 'home'
        ? 'Disposabl'
        : activeTab === 'chat'
          ? 'Chat'
          : activeTab === 'apps'
            ? 'Apps'
            : 'Guides'

  const renderPrimary = () => {
    if (duo.isSplit) {
      return <ChatScreen compact />
    }
    switch (activeTab) {
      case 'home':
        return <HomeScreen />
      case 'chat':
        return (
          <div
            style={{
              flex: '0 0 calc(100vh - 58px - env(safe-area-inset-top, 0px))',
              height: 'calc(100vh - 58px - env(safe-area-inset-top, 0px))',
              maxHeight: 'calc(100vh - 58px - env(safe-area-inset-top, 0px))',
              minHeight: 0,
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <ChatScreen
              onOpenSplit={duo.canToggleSplit ? duo.openSplit : () => setPreviewSheetOpen(true)}
            />
          </div>
        )
      case 'apps':
        return <AppsListScreen />
      case 'guides':
        return <GuidesScreen />
    }
  }

  return (
    <div className="ds-root">
      {/* Desktop / macOS Collapsible Navigation Rail */}
      {showDesktopRail ? (
        <DesktopRail
          duoActive={duo.isSplit}
          canToggleDuo={duo.canToggleSplit}
          onToggleDuo={duo.toggleSplit}
          unreadGuidesCount={unreadGuidesCount}
        />
      ) : null}

      <div className="ds-main-column">
        <TopChromeBar
          title={topTitle}
          duoActive={duo.isSplit}
          canToggleDuo={duo.canToggleSplit}
          onToggleDuo={duo.toggleSplit}
          showBack={showDetailBack}
          onBack={() => selectApp(null, true)}
          showRailControls={!showDesktopRail}
        />

        <DuoContainer
          layout={duo}
          primary={renderPrimary()}
          secondary={
            <WorkspaceRightPanel
              onClose={!duo.isPhysicalDuo ? duo.closeSplit : undefined}
              compact={duo.posture === 'duo-tabletop'}
            />
          }
        />
      </div>

      {/* Native Floating Liquid Glass Bottom Tabs (Hinge-Aware for iPhone Duo!) */}
      {!showDesktopRail ? (
        <MobileBottomDock
          hidden={Boolean(activeStoryId)}
          unreadGuidesCount={unreadGuidesCount}
          duoBookBounds={duo.duoBookDockBounds}
        />
      ) : null}

      {/* Full-Screen Instagram Story Player */}
      <StoryPlayer />

      {/* New App Creation Modal */}
      <NewAppModal />

      {/* Mobile Live App Preview Sheet (Single-Screen Fallback for Duo Split) */}
      {previewSheetOpen ? (
        <UI.Sheet.Root open onOpenChange={setPreviewSheetOpen}>
          <UI.Sheet.Backdrop className="ds-dialog-backdrop" />
          <UI.Sheet.Popup
            aria-label="Live app preview"
            style={{
              position: 'fixed',
              left: 0,
              right: 0,
              bottom: 0,
              height: '86vh',
              borderTopLeftRadius: 26,
              borderTopRightRadius: 26,
              backgroundColor: 'var(--ds-bg)',
              borderTop: '1px solid var(--ds-border-strong)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              zIndex: 70,
            }}
          >
            <WorkspaceRightPanel onClose={() => setPreviewSheetOpen(false)} compact />
          </UI.Sheet.Popup>
        </UI.Sheet.Root>
      ) : null}

      {/* Cross-Platform Toast Feedback */}
      {toast ? (
        <div className="ds-toast-viewport" role="status" aria-live="polite">
          <div className="ds-toast-item">
            {toast.tone === 'success' ? (
              <Glyph name="check" size={14} color="var(--ds-emerald)" />
            ) : toast.tone === 'error' ? (
              <Glyph name="alert" size={14} color="var(--ds-error)" />
            ) : null}
            <span>{toast.text}</span>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function HomeHost({
  actions,
  onOpenSettings,
  onOpenLogin,
}: {
  actions?: ReactNode
  onOpenSettings?: () => void
  onOpenLogin?: () => void
}) {
  const duo = useDuoLayout()
  return (
    <WorkspaceProvider
      actions={actions}
      onOpenSettings={onOpenSettings}
      onOpenLogin={onOpenLogin}
      isSplit={duo.isSplit}
    >
      <WorkspaceShell duo={duo} />
    </WorkspaceProvider>
  )
}

export default function Home({
  actions,
  onOpenSettings,
  onOpenLogin,
}: {
  actions?: ReactNode
  onOpenSettings?: () => void
  onOpenLogin?: () => void
  signedIn?: boolean
  scheme?: string
}) {
  return (
    <DuoRootProvider>
      <HomeHost actions={actions} onOpenSettings={onOpenSettings} onOpenLogin={onOpenLogin} />
    </DuoRootProvider>
  )
}
