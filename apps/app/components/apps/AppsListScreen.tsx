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
import { SharedAppView } from './SharedAppView'

const MENU_POPUP_CLASS =
  'z-[70] min-w-[200px] rounded-xl border border-ds-border-strong bg-ds-elevated p-1 shadow-ds-md'
const MENU_ITEM_CLASS =
  'flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-2 text-start text-[13px] font-medium text-ds-ink box-border hover:bg-ds-hover data-[highlighted]:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'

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
    if (!pendingAppsSearchFocus || (!isSplit && selectedApp)) return
    const timer = setTimeout(() => {
      consumeAppsSearchFocus()
      searchInputRef.current?.focus?.()
    }, 0)
    return () => clearTimeout(timer)
  }, [consumeAppsSearchFocus, isSplit, pendingAppsSearchFocus, selectedApp])

  if (!isSplit && selectedApp) {
    const isOwner = (selectedApp.access ?? 'owner') === 'owner'
    if (appSection === 'settings' && isOwner) {
      return <AppSettingsWorkspace app={selectedApp} hideHeader={!useDesktopChrome} />
    }
    return <AppDetailView app={selectedApp} />
  }

  if (!isSplit && selectedAppSlug && !selectedApp) {
    if (appsLoading) {
      return (
        <div className="flex flex-1 w-full min-h-[360px] flex-col items-center justify-center gap-3 px-5 py-12 text-center">
          <DisposablLoader label="Loading app" />
        </div>
      )
    }
    if (!isDemo) return <SharedAppView appId={selectedAppSlug} embedded />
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
          className="min-h-9 w-full min-w-0 flex-1 border-0 bg-transparent font-sans text-[13px] text-ds-ink caret-ds-ink focus:outline-none"
        />
      )}
      renderRowWrapper={
        enableContextMenu
          ? (app, row) => {
              const isOwner = (app.access ?? 'owner') === 'owner'
              const hasStores =
                isOwner && (app.platforms.includes('ios') || app.platforms.includes('android'))
              return (
                <ContextMenu.Root key={app._id}>
                  <ContextMenu.Trigger>{row}</ContextMenu.Trigger>
                  <ContextMenu.Popup className={MENU_POPUP_CLASS}>
                    <ContextMenu.Item
                      className={MENU_ITEM_CLASS}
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
                        className={MENU_ITEM_CLASS}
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
                        className={MENU_ITEM_CLASS}
                        onClick={() => {
                          hapticSelection()
                          openNearbySheet({
                            app,
                            iosUrl: app.deployments?.find((d) => d.platform === 'ios')?.url,
                            androidUrl: app.deployments?.find((d) => d.platform === 'android')?.url,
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
                  </ContextMenu.Popup>
                </ContextMenu.Root>
              )
            }
          : undefined
      }
    />
  )
}
