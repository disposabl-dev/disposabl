import { One } from 'one'
import * as UI from 'one/ui'
import { useMemo, useState } from 'react'
import { appHealth, formatRelativeTime, type PlatformKey } from '../../lib/types'
import { DisposablLoader } from '../design/Brand'
import { Glyph, PlatformIcon, PlatformStatusGlyph } from '../design/Icons'
import { artworkForSlug } from '../design/showcaseAssets'
import { useWorkspace } from '../shell/WorkspaceContext'
import { AppDetailView } from './AppDetailView'

const CONSUMER_PLATFORMS: readonly PlatformKey[] = ['web', 'ios', 'android', 'macos']

export function AppsListScreen() {
  const { apps, appsLoading, selectedAppSlug, selectApp, setNewAppOpen, launchPromptInChat } =
    useWorkspace()

  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'live' | 'building' | 'error'>('all')
  const [platformFilter, setPlatformFilter] = useState<PlatformKey | 'all'>('all')
  const [sortBy, setSortBy] = useState<'updated' | 'created'>('updated')

  const selectedApp = useMemo(
    () => (selectedAppSlug ? (apps.find((a) => a.slug === selectedAppSlug) ?? null) : null),
    [apps, selectedAppSlug],
  )

  const filteredApps = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = apps.filter((app) => {
      if (q && !app.name.toLowerCase().includes(q) && !app.slug.toLowerCase().includes(q)) {
        return false
      }
      if (statusFilter !== 'all' && appHealth(app.deployments) !== statusFilter) {
        return false
      }
      if (platformFilter !== 'all' && !app.platforms.includes(platformFilter)) {
        return false
      }
      return true
    })
    return [...list].sort((a, b) =>
      sortBy === 'updated'
        ? b.lastActivityAt - a.lastActivityAt
        : b._creationTime - a._creationTime,
    )
  }, [apps, platformFilter, query, sortBy, statusFilter])

  if (selectedApp) {
    return <AppDetailView app={selectedApp} />
  }

  return (
    <main
      className="ds-scroll-pad ds-apps-grid-container"
      style={{
        width: '100%',
        maxWidth: 980,
        marginInline: 'auto',
        padding: '16px 18px 104px',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
      }}
    >
      {/* Search + Sort + New App Controls */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div
          style={{
            flex: 1,
            minWidth: 200,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            minHeight: 42,
            padding: '0 14px',
            borderRadius: 999,
            backgroundColor: 'var(--ds-surface)',
            border: '1px solid var(--ds-border)',
          }}
        >
          <Glyph name="search" size={16} color="var(--ds-ink-muted)" />
          <UI.Input
            aria-label="Search apps"
            placeholder="Search apps…"
            value={query}
            onValueChange={setQuery}
            style={{
              flex: 1,
              border: 0,
              backgroundColor: 'transparent',
              color: 'var(--ds-ink)',
              fontSize: 14,
              fontFamily: 'var(--app-font)',
            }}
          />
          {query ? (
            <button
              type="button"
              className="ds-btn"
              aria-label="Clear search"
              onClick={() => setQuery('')}
              style={{ width: 24, height: 24, color: 'var(--ds-ink-muted)' }}
            >
              <Glyph name="close" size={14} />
            </button>
          ) : null}
        </div>

        <button
          type="button"
          className="ds-btn ds-secondary-pill"
          aria-label={`Sort by ${sortBy === 'updated' ? 'created' : 'updated'}`}
          onClick={() => {
            One.Haptics.selection()
            setSortBy((s) => (s === 'updated' ? 'created' : 'updated'))
          }}
          style={{ minHeight: 42, fontSize: 13 }}
        >
          <Glyph name="clock" size={14} />
          <span>{sortBy === 'updated' ? 'Updated' : 'Created'}</span>
        </button>

        <button
          type="button"
          className="ds-btn ds-primary-pill"
          aria-label="Create new app"
          onClick={() => {
            One.Haptics.impact('light')
            setNewAppOpen(true)
          }}
          style={{ minHeight: 42 }}
        >
          <Glyph name="plus" size={16} />
          <span>New</span>
        </button>
      </div>

      {/* Status + Bare Native Platform Filter Chips */}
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
        {(
          [
            { id: 'all', label: 'All' },
            { id: 'live', label: 'Live' },
            { id: 'building', label: 'Building' },
            { id: 'error', label: 'Error' },
          ] as const
        ).map((s) => {
          const active = statusFilter === s.id
          return (
            <button
              key={s.id}
              type="button"
              className="ds-btn"
              aria-pressed={active}
              onClick={() => {
                One.Haptics.selection()
                setStatusFilter(s.id)
              }}
              style={{
                minHeight: 34,
                padding: '0 13px',
                borderRadius: 999,
                backgroundColor: active ? 'var(--ds-inverse)' : 'var(--ds-surface)',
                color: active ? 'var(--ds-inverse-ink)' : 'var(--ds-ink-secondary)',
                border: active ? '1px solid transparent' : '1px solid var(--ds-border)',
                fontSize: 12.5,
                fontWeight: 600,
              }}
            >
              {s.label}
            </button>
          )
        })}

        <span
          style={{ width: 1, height: 18, backgroundColor: 'var(--ds-border)', marginInline: 2 }}
        />

        {CONSUMER_PLATFORMS.map((p) => {
          const active = platformFilter === p
          return (
            <button
              key={p}
              type="button"
              className="ds-btn"
              aria-label={`Filter by ${p}`}
              aria-pressed={active}
              onClick={() => {
                One.Haptics.selection()
                setPlatformFilter((curr) => (curr === p ? 'all' : p))
              }}
              style={{
                minWidth: 36,
                minHeight: 34,
                padding: '0 10px',
                borderRadius: 999,
                backgroundColor: active ? 'var(--ds-selected)' : 'transparent',
                border: active ? '1px solid var(--ds-border-strong)' : '1px solid transparent',
              }}
            >
              <PlatformIcon platform={p} size={16} />
            </button>
          )
        })}
      </UI.Scroll>

      {/* Loading / Empty / Apps Grid */}
      {appsLoading ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
          <DisposablLoader label="Loading apps" />
        </div>
      ) : filteredApps.length === 0 ? (
        <div
          style={{
            padding: '48px 20px',
            borderRadius: 24,
            backgroundColor: 'var(--ds-surface)',
            border: '1px solid var(--ds-border)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            textAlign: 'center',
            gap: 12,
          }}
        >
          <Glyph name="apps" size={28} color="var(--ds-ink-muted)" />
          <div style={{ fontSize: 16, fontWeight: 650 }}>
            {apps.length === 0 ? 'No apps yet' : 'No matching apps'}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="ds-btn ds-primary-pill"
              onClick={() => setNewAppOpen(true)}
            >
              <Glyph name="plus" size={15} />
              <span>Create App</span>
            </button>
            <button
              type="button"
              className="ds-btn ds-secondary-pill"
              onClick={() => launchPromptInChat('Build my first app', { autoSend: false })}
            >
              <Glyph name="chat" size={15} />
              <span>Build in Chat</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="ds-apps-grid">
          {filteredApps.map((app) => {
            const webDep = app.deployments.find((d) => d.platform === 'web' && d.url)
            const cover = artworkForSlug(app.slug)
            return (
              <article
                key={app._id}
                style={{
                  borderRadius: 22,
                  backgroundColor: 'var(--ds-surface)',
                  border: '1px solid var(--ds-border)',
                  overflow: 'hidden',
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                <button
                  type="button"
                  className="ds-btn"
                  aria-label={`Open ${app.name} details`}
                  onClick={() => {
                    One.Haptics.selection()
                    selectApp(app.slug, true)
                  }}
                  style={{
                    width: '100%',
                    flexDirection: 'column',
                    alignItems: 'stretch',
                    textAlign: 'left',
                    padding: 0,
                  }}
                >
                  <div
                    style={{ position: 'relative', width: '100%', height: 124, overflow: 'hidden' }}
                  >
                    <img
                      src={cover}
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
                        background:
                          'linear-gradient(180deg, transparent 40%, rgba(0,0,0,0.45) 100%)',
                      }}
                    />
                  </div>

                  <div
                    style={{
                      padding: '14px 16px 8px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'baseline',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 16,
                          fontWeight: 700,
                          letterSpacing: '-0.02em',
                          color: 'var(--ds-ink)',
                        }}
                      >
                        {app.name}
                      </span>
                      <span
                        style={{
                          fontSize: 11.5,
                          color: 'var(--ds-ink-muted)',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {formatRelativeTime(app.lastActivityAt)}
                      </span>
                    </div>
                    <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                      {app.slug}.disposabl.dev
                    </span>
                  </div>
                </button>

                {/* Bottom Bar: Bare Native Platform Logos + Quick External Link */}
                <div
                  style={{
                    padding: '8px 16px 14px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    {CONSUMER_PLATFORMS.filter((p) => app.platforms.includes(p)).map((p) => {
                      const dep = app.deployments.find((d) => d.platform === p)
                      return (
                        <PlatformStatusGlyph
                          key={p}
                          platform={p}
                          status={dep?.status}
                          type={dep?.type}
                          size={24}
                        />
                      )
                    })}
                  </div>

                  {webDep?.url ? (
                    <button
                      type="button"
                      className="ds-btn ds-icon-circle-sm"
                      aria-label={`Open ${app.name} live site`}
                      onClick={() => void One.Linking.open(webDep.url!)}
                    >
                      <Glyph name="external" size={14} />
                    </button>
                  ) : null}
                </div>
              </article>
            )
          })}
        </div>
      )}
    </main>
  )
}
