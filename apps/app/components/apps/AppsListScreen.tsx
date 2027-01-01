import { platform } from 'one'
import { ContextMenu, Input } from 'one/ui'
import { lazy, Suspense, useEffect, useMemo, useRef } from 'react'
import { hapticImpact, hapticSelection, openExternalUrl } from '../../lib/native'
import { SAMPLE_APPS } from '../../lib/workspaceData'
import { DisposablLoader } from '../design/Brand'
import { Glyph } from '../design/Icons'
import { MENU_CLS } from '../design/PlatformSelector'
import { useWidthAtLeast } from '../duo/useDuoLayout'
import { AppSettingsWorkspace } from '../settings/AppSettingsModal'
import { useWorkspace } from '../shell/WorkspaceContext'
import { AppDetailView } from './AppDetailView'
import { AppsListView } from './AppsListView'
import { SharedAppView } from './SharedAppView'

const LazyStorePreview = lazy(() =>
  import('../publish/StorePreviewWorkspace').then((m) => ({ default: m.StorePreviewWorkspace })),
)

export function AppsListScreen() {
  const ws = useWorkspace()
  const isWide = useWidthAtLeast(768)
  const useDesktopChrome = platform === 'macos' || (platform === 'web' && isWide)
  const searchRef = useRef<{ focus?: () => void } | null>(null)

  const selectedApp = useMemo(() => {
    if (!ws.selectedAppSlug) return null
    const lower = ws.selectedAppSlug.toLowerCase()
    const match = ws.apps.find(
      (a) => a._id === ws.selectedAppSlug || a.slug.toLowerCase() === lower,
    )
    if (match) return match
    if (ws.isDemo && ws.demoWorkspaceOpen) {
      return (
        SAMPLE_APPS.find((a) => a._id === ws.selectedAppSlug || a.slug.toLowerCase() === lower) ??
        null
      )
    }
    return null
  }, [ws.apps, ws.demoWorkspaceOpen, ws.isDemo, ws.selectedAppSlug])

  useEffect(() => {
    if (!ws.pendingAppsSearchFocus || (!ws.isSplit && selectedApp)) return
    const t = setTimeout(() => {
      ws.consumeAppsSearchFocus()
      searchRef.current?.focus?.()
    }, 0)
    return () => clearTimeout(t)
  }, [ws.consumeAppsSearchFocus, ws.isSplit, ws.pendingAppsSearchFocus, selectedApp])

  if (!ws.isSplit && selectedApp) {
    if (ws.appSection === 'app-store' || ws.appSection === 'play-store') {
      return (
        <Suspense
          fallback={
            <div className="flex min-h-[360px] w-full flex-1 items-center justify-center px-5 py-12">
              <DisposablLoader label="Loading store preview" />
            </div>
          }
        >
          <LazyStorePreview
            app={selectedApp}
            store={ws.appSection === 'app-store' ? 'apple' : 'play'}
          />
        </Suspense>
      )
    }
    return ws.appSection === 'settings' && (selectedApp.access ?? 'owner') === 'owner' ? (
      <AppSettingsWorkspace app={selectedApp} hideHeader={!useDesktopChrome} />
    ) : (
      <AppDetailView app={selectedApp} />
    )
  }

  if (!ws.isSplit && ws.selectedAppSlug && !selectedApp) {
    if (ws.appsLoading)
      return (
        <div className="flex min-h-[360px] w-full flex-1 items-center justify-center px-5 py-12">
          <DisposablLoader label="Loading app" />
        </div>
      )
    if (!ws.isDemo) return <SharedAppView appId={ws.selectedAppSlug} embedded />
  }

  return (
    <AppsListView
      apps={ws.apps}
      loading={ws.appsLoading}
      loadingSlot={<DisposablLoader label="Loading apps" />}
      selectedSlug={ws.isSplit ? (ws.activeApp?._id ?? null) : null}
      onSelectionFeedback={hapticSelection}
      onSelectApp={(app) => ws.openAppSection(app, 'details')}
      onPlatformClick={ws.openAppPlatform}
      onOpenUrl={(url) => void openExternalUrl(url)}
      onCreateApp={() => {
        hapticImpact('light')
        ws.startNewApp()
      }}
      renderSearchInput={({ value, onChange }) => (
        <Input
          ref={(el) => {
            searchRef.current = el as unknown as { focus?: () => void } | null
          }}
          aria-label="Search apps"
          placeholder="Search apps"
          autoCapitalize="none"
          value={value}
          onValueChange={onChange}
          className="min-h-11 w-full min-w-0 flex-1 border-0 bg-transparent font-sans text-base text-ds-ink caret-ds-ink focus:outline-none sm:min-h-9 sm:text-[13px]"
        />
      )}
      renderRowWrapper={
        platform === 'ios' || platform === 'android' || platform === 'macos'
          ? (app, row) => {
              const owner = (app.access ?? 'owner') === 'owner'
              const items = [
                [
                  'Open details',
                  'arrow.up.right.square',
                  'external',
                  () => ws.selectApp(app._id, !ws.isSplit),
                ] as const,
                owner &&
                  ([
                    'Edit in Chat',
                    'bubble.left',
                    'chat',
                    () => ws.launchPromptInChat(`Update ${app.name}: `, { autoSend: false }),
                  ] as const),
                platform === 'macos' &&
                  owner &&
                  (app.platforms.includes('ios') || app.platforms.includes('android')) &&
                  ([
                    'Install nearby',
                    'iphone.and.arrow.forward',
                    'device-install',
                    () =>
                      ws.openNearbySheet({
                        app,
                        iosUrl: app.deployments?.find((d) => d.platform === 'ios')?.url,
                        androidUrl: app.deployments?.find((d) => d.platform === 'android')?.url,
                        platform: app.platforms.includes('ios') ? 'ios' : 'android',
                      }),
                  ] as const),
              ].filter((x): x is Exclude<typeof x, false> => Boolean(x))
              return (
                <ContextMenu.Root key={app._id}>
                  <ContextMenu.Trigger>{row}</ContextMenu.Trigger>
                  <ContextMenu.Popup className={MENU_CLS.popup}>
                    {items.map(([lbl, ios, icon, fn]) => (
                      <ContextMenu.Item
                        key={lbl}
                        className={MENU_CLS.item}
                        onClick={() => {
                          hapticSelection()
                          fn()
                        }}
                      >
                        <ContextMenu.ItemIcon ios={{ name: ios }}>
                          <Glyph name={icon} size={14} />
                        </ContextMenu.ItemIcon>
                        {lbl}
                      </ContextMenu.Item>
                    ))}
                  </ContextMenu.Popup>
                </ContextMenu.Root>
              )
            }
          : undefined
      }
    />
  )
}
