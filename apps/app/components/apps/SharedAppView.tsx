import { useQuery } from 'convex/react'
import { Link } from 'one'
import { Button } from 'one/ui'
import { useMemo } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { AppFeatureKey, AppItem, PlatformKey } from '../../lib/types'
import { useCanUseLiveConvex } from '../../lib/workspaceData'
import { DisposablLoader } from '../design/Brand'
import { Glyph } from '../design/Icons'
import {
  PUB_ACCENT_CTA_CLASS,
  PUB_SECONDARY_CTA_CLASS,
  PublicPageShell,
} from '../home/PublicPageShell'
import { useWorkspaceActions } from '../shell/WorkspaceContext'
import { AppDetailView } from './AppDetailView'

const STATE_SHELL_CLASS =
  'flex flex-1 w-full min-h-[360px] flex-col items-center justify-center gap-3 px-5 py-12 text-center'
const STATE_TITLE_CLASS = 'm-0 font-display text-xl font-semibold tracking-[-0.02em] text-ds-ink'
const STATE_SUB_CLASS = 'm-0 max-w-[40ch] text-sm leading-normal text-ds-ink-secondary'

function LiveSharedAppBody({ appId, embedded = false }: { appId: string; embedded?: boolean }) {
  const { selectApp } = useWorkspaceActions()
  const result = useQuery(api.apps.index.getPublic, { appId })

  const mappedApp = useMemo<AppItem | null>(() => {
    if (!result || result.kind !== 'app') return null
    const { app, deployments, previewCount, lastActivityAt } = result.summary
    return {
      _id: String(app.appId),
      name: app.name,
      slug: app.slug,
      ...(app.iconUrl ? { iconUrl: app.iconUrl } : {}),
      ...(app.url ? { url: app.url } : {}),
      platforms: app.platforms as PlatformKey[],
      features: app.features.filter(
        (f): f is AppFeatureKey =>
          f === 'authentication' ||
          f === 'payments' ||
          f === 'notifications' ||
          f === 'analytics',
      ),
      visibility: app.visibility,
      access: app.access,
      _creationTime: app.createdAt,
      deployments: deployments.map((d) => ({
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
      activePreviewCount: previewCount,
      lastActivityAt,
    }
  }, [result])

  if (result === undefined) {
    return (
      <div className={STATE_SHELL_CLASS}>
        <DisposablLoader label="Loading app" />
      </div>
    )
  }

  if (result === null) {
    return (
      <section className={STATE_SHELL_CLASS} aria-label="App unavailable">
        <Glyph name="lock" size={28} color="var(--ds-ink-muted)" />
        <h1 className={STATE_TITLE_CLASS}>App unavailable</h1>
        <p className={STATE_SUB_CLASS}>This app is private or the link is no longer available.</p>
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          {embedded ? (
            <Button
              className="inline-flex min-h-11 sm:min-h-9 cursor-pointer items-center justify-center rounded-lg border-0 bg-ds-inverse px-4 text-[13px] font-medium text-ds-inverse-ink hover:opacity-90 active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
              onClick={() => selectApp(null, true)}
            >
              Back to Apps
            </Button>
          ) : (
            <>
              <a
                href={`/sign-in?redirectTo=${encodeURIComponent(`/apps/${appId}`)}`}
                className={PUB_ACCENT_CTA_CLASS}
              >
                Sign in
              </a>
              <Link href="/showcase" className={PUB_SECONDARY_CTA_CLASS}>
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
      <section
        className="flex flex-1 w-full items-center justify-center px-4 py-12"
        aria-label="Private app invitation"
      >
        <div className="flex w-full max-w-[400px] flex-col items-center gap-5 rounded-2xl border border-ds-border bg-ds-surface px-6 py-8 text-center shadow-ds-md">
          <Glyph name="lock" size={28} color="var(--ds-ink-muted)" />
          <div className="flex flex-col items-center gap-1.5">
            <h1 className="m-0 font-display text-2xl font-semibold tracking-[-0.025em] text-ds-ink">
              Private app
            </h1>
            <p className="m-0 text-sm leading-normal text-ds-ink-secondary">
              Sign up or sign in with your invited email to open this app.
            </p>
          </div>
          <div className="flex w-full flex-col gap-2.5">
            <a
              href={`/sign-up?redirectTo=${redirectTarget}`}
              className={`${PUB_ACCENT_CTA_CLASS} w-full`}
            >
              Accept Invite
            </a>
            <a
              href={`/sign-in?redirectTo=${redirectTarget}`}
              className={`${PUB_SECONDARY_CTA_CLASS} w-full`}
            >
              Sign in
            </a>
          </div>
        </div>
      </section>
    )
  }

  return mappedApp ? <AppDetailView app={mappedApp} /> : null
}

export function SharedAppView({ appId, embedded = false }: { appId: string; embedded?: boolean }) {
  const liveConvex = useCanUseLiveConvex()
  if (!liveConvex) {
    return (
      <section className={STATE_SHELL_CLASS} aria-label="App unavailable">
        <Glyph name="apps" size={28} color="var(--ds-ink-muted)" />
        <h1 className={STATE_TITLE_CLASS}>App unavailable offline</h1>
        <p className={STATE_SUB_CLASS}>Connect to Disposabl to view shared apps.</p>
      </section>
    )
  }
  return <LiveSharedAppBody appId={appId} embedded={embedded} />
}

export function SharedAppPage({ appId }: { appId: string }) {
  return (
    <PublicPageShell activePage="showcase">
      <div className="mx-auto w-full max-w-[820px]">
        <SharedAppView appId={appId} />
      </div>
    </PublicPageShell>
  )
}
