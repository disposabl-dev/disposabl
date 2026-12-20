import { platform } from 'one'
import { ContextMenu, Input, Menu, Scroll } from 'one/ui'
import { useEffect, useMemo, useRef } from 'react'
import { hapticImpact, hapticSelection, openExternalUrl } from '../../lib/native'
import { DisposablLoader } from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'
import { AppDetailView } from './AppDetailView'
import { AppsListView } from './AppsListView'

export function AppsListScreen() {
  const {
    apps,
    appsLoading,
    activeApp,
    isSplit,
    selectedAppSlug,
    selectApp,
    appsSearchFocusNonce,
    openAppPlatform,
    openPublishSheet,
    launchPromptInChat,
    startNewApp,
  } = useWorkspace()

  const selectedApp = useMemo(
    () => (selectedAppSlug ? (apps.find((a) => a.slug === selectedAppSlug) ?? null) : null),
    [apps, selectedAppSlug],
  )
  const searchInputRef = useRef<{ focus?: () => void } | null>(null)
  const lastSearchFocusRef = useRef(appsSearchFocusNonce)

  useEffect(() => {
    if (appsSearchFocusNonce <= 0 || appsSearchFocusNonce === lastSearchFocusRef.current) return
    if (!isSplit && selectedApp) return
    lastSearchFocusRef.current = appsSearchFocusNonce
    const timer = setTimeout(() => {
      searchInputRef.current?.focus?.()
    }, 0)
    return () => clearTimeout(timer)
  }, [appsSearchFocusNonce, isSplit, selectedApp])

  if (!isSplit && selectedApp) {
    return <AppDetailView app={selectedApp} />
  }

  const isTouchNative = platform === 'ios' || platform === 'android'

  return (
    <AppsListView
      apps={apps}
      loading={appsLoading}
      loadingSlot={<DisposablLoader label="Loading apps" />}
      selectedSlug={isSplit ? (activeApp?.slug ?? null) : null}
      onSelectionFeedback={hapticSelection}
      onSelectApp={(app) => selectApp(app.slug, !isSplit)}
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
          placeholder="Search apps…"
          value={value}
          onValueChange={onChange}
          style={{
            flex: 1,
            minHeight: 36,
            border: 0,
            backgroundColor: 'transparent',
            color: 'var(--ds-ink)',
            fontSize: 14,
            fontFamily: 'var(--app-font)',
          }}
        />
      )}
      renderFilterContainer={(children) => (
        <Scroll
          axis="x"
          showsHorizontalScrollIndicator={false}
          style={{ width: '100%' }}
          contentStyle={{
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            paddingBottom: 2,
          }}
        >
          {children}
        </Scroll>
      )}
      renderExtraFilter={({ value, options, onChange }) => {
        const activeExtra = options.find((o) => o.id === value)
        return (
          <Menu.Root>
            <Menu.Trigger
              className="ds-btn ds-filter-chip"
              aria-label="More platform filters"
              data-active={activeExtra ? 'true' : undefined}
            >
              {activeExtra ? <PlatformIcon platform={activeExtra.id} size={13.5} /> : null}
              <span>{activeExtra ? activeExtra.label : 'More'}</span>
              <Glyph name="chevron-down" size={11} />
            </Menu.Trigger>
            <Menu.Popup align="start" sideOffset={6} className="ds-menu-popup">
              <Menu.RadioGroup
                value={activeExtra ? activeExtra.id : 'all'}
                onValueChange={(next) =>
                  onChange(next === 'all' ? 'all' : (next as (typeof options)[number]['id']))
                }
              >
                <Menu.RadioItem value="all" closeOnClick className="ds-menu-item">
                  <span style={{ flex: 1 }}>All platforms</span>
                  <Menu.RadioItemIndicator>
                    <Glyph name="check" size={13} color="var(--ds-ink)" />
                  </Menu.RadioItemIndicator>
                </Menu.RadioItem>
                <Menu.Separator
                  style={{ height: 1, margin: '4px 6px', backgroundColor: 'var(--ds-border)' }}
                />
                {options.map((opt) => (
                  <Menu.RadioItem key={opt.id} value={opt.id} closeOnClick className="ds-menu-item">
                    <Menu.ItemIcon ios={{ name: 'terminal' }}>
                      <PlatformIcon platform={opt.id} size={13.5} />
                    </Menu.ItemIcon>
                    <span style={{ flex: 1 }}>{opt.label}</span>
                    <Menu.RadioItemIndicator>
                      <Glyph name="check" size={13} color="var(--ds-ink)" />
                    </Menu.RadioItemIndicator>
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </Menu.Popup>
          </Menu.Root>
        )
      }}
      renderRowWrapper={
        isTouchNative
          ? (app, row) => {
              const hasStores = app.platforms.includes('ios') || app.platforms.includes('android')
              return (
                <ContextMenu.Root key={app._id}>
                  <ContextMenu.Trigger>{row}</ContextMenu.Trigger>
                  <ContextMenu.Popup className="ds-menu-popup">
                    <ContextMenu.Item
                      className="ds-menu-item"
                      onClick={() => {
                        hapticSelection()
                        selectApp(app.slug, !isSplit)
                      }}
                    >
                      <ContextMenu.ItemIcon ios={{ name: 'arrow.up.right.square' }}>
                        <Glyph name="external" size={14} />
                      </ContextMenu.ItemIcon>
                      Open details
                    </ContextMenu.Item>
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
