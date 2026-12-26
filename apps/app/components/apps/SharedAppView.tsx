import { useQuery } from 'convex/react'
import { Link } from 'one'
import { useMemo } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { AppItem, PlatformKey } from '../../lib/types'
import { canUseLiveConvex } from '../../lib/workspaceData'
import { AppGlyphTile, DisposablLoader } from '../design/Brand'
import { Glyph } from '../design/Icons'
import { PublicPageShell } from '../home/PublicPageShell'
import { useWorkspace } from '../shell/WorkspaceContext'
import { AppDetailView } from './AppDetailView'

function LiveSharedAppBody({ appId, embedded = false }: { appId: string; embedded?: boolean }) {
  const { selectApp } = useWorkspace()
  const result = useQuery(api.v2.apps.index.getPublic, { appId })

  const mappedApp = useMemo<AppItem | null>(() => {
    if (!result || result.kind !== 'app') return null
    const entry = result.summary
    return {
      _id: String(entry.app.appId),
      name: entry.app.name,
      slug: entry.app.slug,
      ...(entry.app.iconUrl ? { iconUrl: entry.app.iconUrl } : {}),
      ...(entry.app.url ? { url: entry.app.url } : {}),
      platforms: entry.app.platforms as PlatformKey[],
      features: entry.app.features.filter((f): f is 'authentication' => f === 'authentication'),
      visibility: entry.app.visibility,
      access: entry.app.access,
      isV2: true,
      _creationTime: entry.app.createdAt,
      deployments: entry.deployments.map((d) => ({
        _id: String(d._id),
        platform: d.platform as PlatformKey,
        environment: (d.previewId ? 'preview' : 'production') as 'preview' | 'production',
        status: d.status,
        type: d.type,
        commitSha: d.commitSha,
        ...(d.url ? { url: d.url } : {}),
        updatedAt: d.updatedAt,
        ...(d.artifacts ? { artifacts: d.artifacts } : {}),
      })),
      activePreviewCount: entry.previewCount,
      lastActivityAt: entry.lastActivityAt,
    }
  }, [result])

  if (result === undefined) {
    return (
      <div className="ds-shared-state">
        <DisposablLoader label="Loading app" />
      </div>
    )
  }

  if (result === null) {
    return (
      <section className="ds-shared-state" aria-label="App unavailable">
        <Glyph name="lock" size={28} color="var(--ds-ink-muted)" />
        <h1 className="ds-shared-state-title">App unavailable</h1>
        <p className="ds-shared-state-sub">
          This app is private or the link is no longer available.
        </p>
        <div className="ds-row" style={{ gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
          {embedded ? (
            <button
              type="button"
              className="ds-btn ds-primary-pill"
              onClick={() => selectApp(null, true)}
            >
              Back to Apps
            </button>
          ) : (
            <>
              <a
                href={`/sign-in?redirectTo=${encodeURIComponent(`/apps/${appId}`)}`}
                className="ds-pub-accent-cta"
              >
                Sign in
              </a>
              <Link href="/showcase" className="ds-pub-secondary-cta">
                Browse Showcase
              </Link>
            </>
          )}
        </div>
      </section>
    )
  }

  if (result.kind === 'invite_gate') {
    const redirectTarget = encodeURIComponent(`/apps/${appId}`)
    return (
      <section className="ds-invite-gate" aria-label={`Invitation to ${result.name}`}>
        <div className="ds-invite-card">
          <AppGlyphTile
            name={result.name}
            slug={String(result.appId)}
            iconUrl={result.iconUrl}
            size={64}
          />
          <div className="ds-col" style={{ gap: 6, alignItems: 'center' }}>
            <h1 className="ds-invite-title">{result.name}</h1>
            <p className="ds-invite-sub">
              Sign up or sign in with your invited email to open this app.
            </p>
          </div>
          <div className="ds-col" style={{ gap: 10, width: '100%' }}>
            <a
              href={`/sign-up?redirectTo=${redirectTarget}`}
              className="ds-pub-accent-cta"
              style={{ width: '100%' }}
            >
              Accept Invite
            </a>
            <a
              href={`/sign-in?redirectTo=${redirectTarget}`}
              className="ds-pub-secondary-cta"
              style={{ width: '100%' }}
            >
              Sign in
            </a>
          </div>
        </div>
      </section>
    )
  }

  if (!mappedApp) return null
  return <AppDetailView app={mappedApp} />
}

export function SharedAppView({ appId, embedded = false }: { appId: string; embedded?: boolean }) {
  if (!canUseLiveConvex()) {
    return (
      <section className="ds-shared-state" aria-label="App unavailable">
        <Glyph name="apps" size={28} color="var(--ds-ink-muted)" />
        <h1 className="ds-shared-state-title">App unavailable offline</h1>
        <p className="ds-shared-state-sub">Connect to Disposabl to view shared apps.</p>
      </section>
    )
  }
  return <LiveSharedAppBody appId={appId} embedded={embedded} />
}

export function SharedAppPage({ appId }: { appId: string }) {
  return (
    <PublicPageShell activePage="showcase">
      <div className="ds-pub-shared-wrap">
        <SharedAppView appId={appId} />
      </div>
    </PublicPageShell>
  )
}
