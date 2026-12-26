import { platform } from 'one'
import { ContextMenu, Input } from 'one/ui'
import { useEffect, useMemo, useRef } from 'react'
import { hapticImpact, hapticSelection, openExternalUrl } from '../../lib/native'
import { DisposablLoader } from '../design/Brand'
import { Glyph } from '../design/Icons'
import { useWidthAtLeast } from '../duo/useDuoLayout'
import { AppSettingsWorkspace } from '../settings/AppSettingsModal'
import { useWorkspace } from '../shell/WorkspaceContext'
import { AppDetailView } from './AppDetailView'
import { AppsListView } from './AppsListView'
import { PublishingWorkspace } from './PublishingWorkspace'
import { SharedAppView } from './SharedAppView'

export function AppsListScreen() {
  const {
    apps,
    appsLoading,
    activeApp,
    isDemo,
    isSplit,
    selectedAppSlug,
    selectApp,
    appSection,
    openAppSection,
    pendingAppsSearchFocus,
    consumeAppsSearchFocus,
    openAppPlatform,
    openPublishSheet,
    closePublishSheet,
    openNearbySheet,
    launchPromptInChat,
    startNewApp,
  } = useWorkspace()
  const isWide = useWidthAtLeast(768)
  const useDesktopChrome = platform === 'macos' || (platform === 'web' && isWide)

  const selectedApp = useMemo(
    () =>
      selectedAppSlug
        ? (apps.find(
            (a) =>
              a._id === selectedAppSlug || a.slug.toLowerCase() === selectedAppSlug.toLowerCase(),
          ) ?? null)
        : null,
    [apps, selectedAppSlug],
  )
  const searchInputRef = useRef<{ focus?: () => void } | null>(null)

  useEffect(() => {
    if (!pendingAppsSearchFocus) return
    if (!isSplit && selectedApp) return
    const timer = setTimeout(() => {
      consumeAppsSearchFocus()
      searchInputRef.current?.focus?.()
    }, 0)
    return () => clearTimeout(timer)
  }, [consumeAppsSearchFocus, isSplit, pendingAppsSearchFocus, selectedApp])

  if (!isSplit && selectedApp) {
    const isOwner = (selectedApp.access ?? 'owner') === 'owner'
    if (appSection === 'publish' && isOwner && !selectedApp.isV2) {
      return (
        <PublishingWorkspace
          app={selectedApp}
          hideHeader={!useDesktopChrome}
          showBack={false}
          onBack={closePublishSheet}
        />
      )
    }
    if (appSection === 'settings' && isOwner) {
      return <AppSettingsWorkspace app={selectedApp} hideHeader={!useDesktopChrome} />
    }
    return <AppDetailView app={selectedApp} />
  }

  if (!isSplit && selectedAppSlug && !selectedApp) {
    if (appsLoading) {
      return (
        <div className="ds-shared-state">
          <DisposablLoader label="Loading app" />
        </div>
      )
    }
    if (!isDemo) {
      return <SharedAppView appId={selectedAppSlug} embedded />
    }
  }

  const enableContextMenu = platform === 'ios' || platform === 'android' || platform === 'macos'

  return (
    <AppsListView
      apps={apps}
      loading={appsLoading}
      loadingSlot={<DisposablLoader label="Loading apps" />}
      selectedSlug={isSplit ? (activeApp?._id ?? null) : null}
      onSelectionFeedback={hapticSelection}
      onSelectApp={(app) => openAppSection(app, 'details')}
      onPlatformClick={(app, target) => openAppPlatform(app, target)}
      onOpenUrl={(url) => void openExternalUrl(url)}
      onCreateApp={() => {
        hapticImpact('light')
        startNewApp()
      }}
      renderSearchInput={({ value, onChange }) => (
        <Input
          ref={(el) => {
            searchInputRef.current = el as unknown as { focus?: () => void } | null
          }}
          aria-label="Search apps"
          placeholder="Search apps"
          value={value}
          onValueChange={onChange}
          style={{
            flex: 1,
            width: '100%',
            minWidth: 0,
            minHeight: 36,
            border: 0,
            backgroundColor: 'transparent',
            color: 'var(--ds-ink)',
            fontSize: 13,
            fontFamily: 'var(--app-font)',
          }}
        />
      )}
      renderRowWrapper={
        enableContextMenu
          ? (app, row) => {
              const isOwner = (app.access ?? 'owner') === 'owner'
              const hasStores =
                isOwner &&
                !app.isV2 &&
                (app.platforms.includes('ios') || app.platforms.includes('android'))
              const iosDep = app.deployments?.find((d) => d.platform === 'ios')
              const androidDep = app.deployments?.find((d) => d.platform === 'android')
              return (
                <ContextMenu.Root key={app._id}>
                  <ContextMenu.Trigger>{row}</ContextMenu.Trigger>
                  <ContextMenu.Popup className="ds-menu-popup">
                    <ContextMenu.Item
                      className="ds-menu-item"
                      onClick={() => {
                        hapticSelection()
                        selectApp(app._id, !isSplit)
                      }}
                    >
                      <ContextMenu.ItemIcon ios={{ name: 'arrow.up.right.square' }}>
                        <Glyph name="external" size={14} />
                      </ContextMenu.ItemIcon>
                      Open details
                    </ContextMenu.Item>
                    {isOwner ? (
                      <ContextMenu.Item
                        className="ds-menu-item"
                        onClick={() => {
                          hapticSelection()
                          launchPromptInChat(`Update ${app.name}: `, { autoSend: false })
                        }}
                      >
                        <ContextMenu.ItemIcon ios={{ name: 'bubble.left' }}>
                          <Glyph name="chat" size={14} />
                        </ContextMenu.ItemIcon>
                        Edit in Chat
                      </ContextMenu.Item>
                    ) : null}
                    {platform === 'macos' && hasStores ? (
                      <ContextMenu.Item
                        className="ds-menu-item"
                        onClick={() => {
                          hapticSelection()
                          openNearbySheet({
                            app,
                            iosUrl: iosDep?.url,
                            androidUrl: androidDep?.url,
                            platform: app.platforms.includes('ios') ? 'ios' : 'android',
                          })
                        }}
                      >
                        <ContextMenu.ItemIcon ios={{ name: 'iphone.and.arrow.forward' }}>
                          <Glyph name="device-install" size={14} />
                        </ContextMenu.ItemIcon>
                        Install nearby
                      </ContextMenu.Item>
                    ) : null}
                    {hasStores ? (
                      <ContextMenu.Item
                        className="ds-menu-item"
                        onClick={() => {
                          hapticSelection()
                          openPublishSheet({
                            app,
                            store: app.platforms.includes('ios') ? 'apple' : 'play',
                          })
                        }}
                      >
                        <ContextMenu.ItemIcon ios={{ name: 'square.and.arrow.up' }}>
                          <Glyph name="share" size={14} />
                        </ContextMenu.ItemIcon>
                        Publish
                      </ContextMenu.Item>
                    ) : null}
                  </ContextMenu.Popup>
                </ContextMenu.Root>
              )
            }
          : undefined
      }
    />
  )
}
