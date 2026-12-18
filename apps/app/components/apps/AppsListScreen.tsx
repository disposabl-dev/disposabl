import { One } from 'one'
import * as UI from 'one/ui'
import { useMemo } from 'react'
import { DisposablLoader } from '../design/Brand'
import { artworkForSlug } from '../design/showcaseAssets'
import { useWorkspace } from '../shell/WorkspaceContext'
import { AppDetailView } from './AppDetailView'
import { AppsListView } from './AppsListView'

export function AppsListScreen() {
  const { apps, appsLoading, selectedAppSlug, selectApp, setNewAppOpen, launchPromptInChat } =
    useWorkspace()

  const selectedApp = useMemo(
    () => (selectedAppSlug ? (apps.find((a) => a.slug === selectedAppSlug) ?? null) : null),
    [apps, selectedAppSlug],
  )

  if (selectedApp) {
    return <AppDetailView app={selectedApp} />
  }

  return (
    <AppsListView
      apps={apps}
      loading={appsLoading}
      loadingSlot={<DisposablLoader label="Loading apps" />}
      onSelectionFeedback={() => One.Haptics.selection()}
      onSelectApp={(app) => selectApp(app.slug, true)}
      onOpenUrl={(url) => void One.Linking.open(url)}
      onCreateApp={() => {
        One.Haptics.impact('light')
        setNewAppOpen(true)
      }}
      onBuildInChat={() => launchPromptInChat('Build my first app', { autoSend: false })}
      renderSearchInput={({ value, onChange }) => (
        <UI.Input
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
        <UI.Scroll
          axis="x"
          showsHorizontalScrollIndicator={false}
          style={{ width: '100%' }}
          contentStyle={{
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingBottom: 2,
          }}
        >
          {children}
        </UI.Scroll>
      )}
      renderCover={(app) => (
        <div style={{ position: 'relative', width: '100%', height: 124, overflow: 'hidden' }}>
          <img
            src={artworkForSlug(app.slug)}
            alt=""
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              display: 'block',
            }}
          />
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background: 'linear-gradient(180deg, transparent 40%, rgba(0,0,0,0.45) 100%)',
            }}
          />
        </div>
      )}
    />
  )
}
