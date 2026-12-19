import { Input, Scroll } from 'one/ui'
import { useMemo } from 'react'
import { hapticImpact, hapticSelection, openExternalUrl } from '../../lib/native'
import { DisposablLoader } from '../design/Brand'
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
    setNewAppOpen,
    launchPromptInChat,
  } = useWorkspace()

  const selectedApp = useMemo(
    () => (selectedAppSlug ? (apps.find((a) => a.slug === selectedAppSlug) ?? null) : null),
    [apps, selectedAppSlug],
  )

  // In dual-pane mode (iPhone Duo unfolded or macOS/Desktop split), keep the Apps list
  // in the left pane as master while the right pane displays the live preview & unified releases!
  if (!isSplit && selectedApp) {
    return <AppDetailView app={selectedApp} />
  }

  return (
    <AppsListView
      apps={apps}
      loading={appsLoading}
      loadingSlot={<DisposablLoader label="Loading apps" />}
      selectedSlug={isSplit ? (activeApp?.slug ?? null) : null}
      onSelectionFeedback={hapticSelection}
      onSelectApp={(app) => selectApp(app.slug, !isSplit)}
      onOpenUrl={(url) => void openExternalUrl(url)}
      onCreateApp={() => {
        hapticImpact('light')
        setNewAppOpen(true)
      }}
      onBuildInChat={() => launchPromptInChat('Build my first app', { autoSend: false })}
      renderSearchInput={({ value, onChange }) => (
        <Input
          aria-label="Search apps"
          placeholder="Search apps…"
          value={value}
          onValueChange={onChange}
          style={{
            flex: 1,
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
            gap: 5,
            paddingBottom: 2,
          }}
        >
          {children}
        </Scroll>
      )}
    />
  )
}
