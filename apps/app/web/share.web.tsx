import '../components/design/tokens.css'
import '../components/studio.web.css'
import { Badge, Button, Card } from '@disposabl/kit/client/ui'
import { WebAuthOverlay, useWebAuth } from '@disposabl/kit/client/auth/web'
import { useConvexAuth, useMutation, useQuery } from 'convex/react'
import { Head, Link, usePathname } from 'one'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../packages/backend/convex/_generated/dataModel'
import {
  parseShareTokenFromLocation,
  resolveBinaryArtifactUrl,
  resolveStoreUrl,
  SHARE_PENDING_TOKEN_KEY,
  SHARE_TOKEN_RE,
} from '../lib/appDistribution'
import type { AppItem } from '../lib/types'
import { AppGlyphTile, DisposablInlineLoader, DisposablMark } from '../components/design/Brand'
import { Glyph, PlatformIcon } from '../components/design/Icons'

const DISPOSABL_MAC_DOWNLOAD_URL = 'https://www.disposabl.dev/downloads'
const APPDROP_URL = 'https://appdrop.app'

function savePendingToken(token: string) {
  try {
    window.localStorage.setItem(SHARE_PENDING_TOKEN_KEY, token)
  } catch {
    // Ignore storage errors in private mode.
  }
}

function clearPendingToken() {
  try {
    window.localStorage.removeItem(SHARE_PENDING_TOKEN_KEY)
  } catch {
    // Ignore storage errors.
  }
}

function ShareShell({ children }: { children: React.ReactNode }) {
  return (
    <main
      className="ds-root"
      style={{
        minHeight: '100dvh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        backgroundColor: 'var(--ds-bg)',
      }}
    >
      <div className="ds-col" style={{ width: 'min(440px, 100%)', gap: 20 }}>
        <Link
          href="/"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            minHeight: 44,
            paddingInline: 12,
            borderRadius: 10,
            alignSelf: 'center',
            textDecoration: 'none',
            color: 'var(--ds-ink)',
            fontWeight: 600,
            fontSize: 15,
          }}
        >
          <DisposablMark size={22} />
          <span>Disposabl</span>
        </Link>
        {children}
      </div>
    </main>
  )
}

function SharedInstallCard({ appId }: { appId: Id<'apps'> }) {
  const detail = useQuery(api.apps.index.get, { appId })
  const [iosStage, setIosStage] = useState<'ask' | 'mac' | 'nomac'>('ask')

  const appItem: AppItem | null = useMemo(() => {
    if (!detail) return null
    return {
      ...detail.app,
      _id: String(detail.app._id),
      deployments: detail.deployments.map((d) => ({ ...d, _id: String(d._id) })),
      activePreviewCount: 0,
      lastActivityAt: detail.app._creationTime,
    }
  }, [detail])

  if (detail === undefined) {
    return (
      <Card style={{ padding: 24, alignItems: 'center', gap: 10 }}>
        <DisposablInlineLoader />
        <span style={{ fontSize: 13, color: 'var(--ds-ink-muted)' }}>Loading app…</span>
      </Card>
    )
  }

  if (!appItem) {
    return (
      <Card style={{ padding: 24, gap: 12 }}>
        <h1 className="ds-modal-title" style={{ margin: 0 }}>
          App unavailable
        </h1>
        <p className="ds-modal-lead" style={{ margin: 0 }}>
          You no longer have access to this app.
        </p>
        <Link href="/apps" className="ds-btn ds-secondary-pill" style={{ alignSelf: 'flex-start' }}>
          Open Disposabl
        </Link>
      </Card>
    )
  }

  const webUrl = appItem.deployments.find((d) => d.platform === 'web' && d.url)?.url
  const hasAndroid =
    appItem.platforms.includes('android') ||
    appItem.deployments.some((d) => d.platform === 'android')
  const hasIos =
    appItem.platforms.includes('ios') || appItem.deployments.some((d) => d.platform === 'ios')
  const androidStoreUrl = resolveStoreUrl(appItem, 'android')
  const androidApkUrl = resolveBinaryArtifactUrl(appItem, 'android')
  const iosStoreUrl = resolveStoreUrl(appItem, 'ios')
  const iosIpaUrl = resolveBinaryArtifactUrl(appItem, 'ios')

  return (
    <Card style={{ padding: 24, gap: 20 }}>
      <div className="ds-row" style={{ gap: 14 }}>
        <AppGlyphTile name={appItem.name} slug={appItem.slug} iconUrl={appItem.iconUrl} size={52} />
        <div className="ds-col" style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <h1
            className="ds-truncate"
            style={{ margin: 0, fontSize: 18, fontWeight: 600, color: 'var(--ds-ink)' }}
          >
            {appItem.name}
          </h1>
          <div className="ds-row" style={{ gap: 6 }}>
            <Badge tone="neutral">Read-only</Badge>
          </div>
        </div>
      </div>

      {webUrl ? (
        <a
          href={webUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="ds-btn ds-primary-pill"
          style={{ width: '100%', minHeight: 44, textDecoration: 'none' }}
        >
          <span>Open web app</span>
          <Glyph name="external" size={14} />
        </a>
      ) : null}

      {hasAndroid ? (
        <div className="ds-col" style={{ gap: 8 }}>
          <div className="ds-row" style={{ gap: 8 }}>
            <PlatformIcon platform="android" size={18} />
            <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--ds-ink)' }}>Android</span>
          </div>
          <a
            href={androidApkUrl}
            className="ds-btn ds-coral-pill"
            style={{ width: '100%', minHeight: 44, textDecoration: 'none' }}
          >
            <Glyph name="download" size={15} />
            <span>Download APK</span>
          </a>
          {androidStoreUrl ? (
            <a
              href={androidStoreUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="ds-btn ds-secondary-pill"
              style={{ width: '100%', minHeight: 40, textDecoration: 'none' }}
            >
              <span>Open Google Play</span>
              <Glyph name="external" size={13} />
            </a>
          ) : null}
        </div>
      ) : null}

      {hasIos ? (
        <div
          className="ds-col"
          style={{
            gap: 10,
            paddingTop: hasAndroid ? 16 : 0,
            borderTop: hasAndroid ? '1px solid var(--ds-border)' : undefined,
          }}
        >
          <div className="ds-row-between">
            <div className="ds-row" style={{ gap: 8 }}>
              <PlatformIcon platform="ios" size={18} />
              <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--ds-ink)' }}>iPhone</span>
            </div>
            {iosStage !== 'ask' ? (
              <Button variant="ghost" size="sm" onClick={() => setIosStage('ask')}>
                Change
              </Button>
            ) : null}
          </div>

          {iosStage === 'ask' ? (
            <div className="ds-col" style={{ gap: 8 }}>
              <span style={{ fontSize: 13.5, fontWeight: 500, color: 'var(--ds-ink-secondary)' }}>
                Have a Mac?
              </span>
              <div className="ds-row" style={{ gap: 8 }}>
                <Button
                  variant="secondary"
                  size="md"
                  style={{ flex: 1 }}
                  onClick={() => setIosStage('mac')}
                >
                  Yes, I have a Mac
                </Button>
                <Button
                  variant="secondary"
                  size="md"
                  style={{ flex: 1 }}
                  onClick={() => setIosStage('nomac')}
                >
                  No Mac
                </Button>
              </div>
            </div>
          ) : iosStage === 'mac' ? (
            <div className="ds-col" style={{ gap: 8 }}>
              <span style={{ fontSize: 13, lineHeight: 1.45, color: 'var(--ds-ink-secondary)' }}>
                Install Disposabl for Mac to sign with your Apple ID and install over Wi-Fi or USB.
              </span>
              <a
                href={DISPOSABL_MAC_DOWNLOAD_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="ds-btn ds-coral-pill"
                style={{ width: '100%', minHeight: 44, textDecoration: 'none' }}
              >
                <span>Get Disposabl for Mac</span>
                <Glyph name="external" size={14} />
              </a>
            </div>
          ) : (
            <div className="ds-col" style={{ gap: 8 }}>
              <span style={{ fontSize: 13, lineHeight: 1.45, color: 'var(--ds-ink-secondary)' }}>
                Download the build file, then upload it on AppDrop to install on your iPhone.
              </span>
              <a
                href={iosIpaUrl}
                className="ds-btn ds-coral-pill"
                style={{ width: '100%', minHeight: 44, textDecoration: 'none' }}
              >
                <Glyph name="download" size={15} />
                <span>Download IPA</span>
              </a>
              <a
                href={APPDROP_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="ds-btn ds-secondary-pill"
                style={{ width: '100%', minHeight: 42, textDecoration: 'none' }}
              >
                <span>Open AppDrop</span>
                <Glyph name="external" size={13} />
              </a>
            </div>
          )}

          {iosStoreUrl ? (
            <a
              href={iosStoreUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="ds-btn ds-secondary-pill"
              style={{ width: '100%', minHeight: 40, textDecoration: 'none' }}
            >
              <span>Open TestFlight</span>
              <Glyph name="external" size={13} />
            </a>
          ) : null}
        </div>
      ) : null}

      <div
        className="ds-row"
        style={{
          justifyContent: 'center',
          paddingTop: 12,
          borderTop: '1px solid var(--ds-border)',
        }}
      >
        <Link
          href={`/apps/${encodeURIComponent(appItem.slug)}` as '/apps'}
          style={{ fontSize: 13, fontWeight: 500, color: 'var(--ds-ink-secondary)' }}
        >
          View in Disposabl
        </Link>
      </div>
    </Card>
  )
}

function ShareContent({ token }: { token: string }) {
  const { isAuthenticated, isLoading } = useConvexAuth()
  const preview = useQuery(api.apps.sharing.previewLink, token ? { token } : 'skip')
  const redeem = useMutation(api.apps.sharing.redeemLink)
  const [authOpen, setAuthOpen] = useState(false)
  const [redeemedAppId, setRedeemedAppId] = useState<Id<'apps'> | null>(null)
  const [redeemError, setRedeemError] = useState<string | null>(null)
  const startedRef = useRef<string | null>(null)

  useEffect(() => {
    if (!token || !SHARE_TOKEN_RE.test(token)) return
    if (!isLoading && !isAuthenticated) {
      savePendingToken(token)
    }
  }, [isAuthenticated, isLoading, token])

  useEffect(() => {
    if (!token || !isAuthenticated || preview?.status !== 'valid') return
    if (startedRef.current === token) return
    startedRef.current = token
    clearPendingToken()
    setAuthOpen(false)
    setRedeemError(null)
    void redeem({ token }).then(
      (res) => setRedeemedAppId(res.appId),
      (err) => {
        startedRef.current = null
        setRedeemError(err instanceof Error ? err.message : 'Could not join this app.')
      },
    )
  }, [isAuthenticated, preview?.status, redeem, token])

  if (!token || !SHARE_TOKEN_RE.test(token)) {
    return (
      <Card style={{ padding: 24, gap: 12 }}>
        <h1 className="ds-modal-title" style={{ margin: 0 }}>
          Invalid share link
        </h1>
        <p className="ds-modal-lead" style={{ margin: 0 }}>
          Check the link and try again.
        </p>
        <Link href="/" className="ds-btn ds-secondary-pill" style={{ alignSelf: 'flex-start' }}>
          Go home
        </Link>
      </Card>
    )
  }

  if (preview === undefined || isLoading) {
    return (
      <Card style={{ padding: 24, alignItems: 'center', gap: 10 }}>
        <DisposablInlineLoader />
        <span style={{ fontSize: 13, color: 'var(--ds-ink-muted)' }}>Checking share link…</span>
      </Card>
    )
  }

  if (preview.status === 'invalid') {
    clearPendingToken()
    return (
      <Card style={{ padding: 24, gap: 12 }}>
        <h1 className="ds-modal-title" style={{ margin: 0 }}>
          Link no longer active
        </h1>
        <p className="ds-modal-lead" style={{ margin: 0 }}>
          This share link was revoked or does not exist. Ask the owner for a new link.
        </p>
        <Link href="/" className="ds-btn ds-secondary-pill" style={{ alignSelf: 'flex-start' }}>
          Go home
        </Link>
      </Card>
    )
  }

  if (isAuthenticated && redeemedAppId) {
    return <SharedInstallCard appId={redeemedAppId} />
  }

  if (isAuthenticated) {
    return (
      <Card style={{ padding: 24, gap: 12, alignItems: 'center' }}>
        {redeemError ? (
          <>
            <p role="alert" style={{ margin: 0, fontSize: 13.5, color: 'var(--ds-error)' }}>
              {redeemError}
            </p>
            <Button variant="secondary" size="sm" onClick={() => window.location.reload()}>
              Try again
            </Button>
          </>
        ) : (
          <>
            <DisposablInlineLoader />
            <span style={{ fontSize: 13, color: 'var(--ds-ink-muted)' }}>
              Opening {preview.name}…
            </span>
          </>
        )}
      </Card>
    )
  }

  return (
    <>
      <Card style={{ padding: 24, gap: 20 }}>
        <div className="ds-row" style={{ gap: 14 }}>
          <AppGlyphTile
            name={preview.name}
            slug={preview.slug}
            iconUrl={preview.iconUrl}
            size={52}
          />
          <div className="ds-col" style={{ flex: 1, minWidth: 0, gap: 4 }}>
            <h1
              className="ds-truncate"
              style={{ margin: 0, fontSize: 18, fontWeight: 600, color: 'var(--ds-ink)' }}
            >
              {preview.name}
            </h1>
            <span style={{ fontSize: 13, color: 'var(--ds-ink-muted)' }}>
              Shared app · Read-only
            </span>
          </div>
        </div>
        <p className="ds-modal-lead" style={{ margin: 0 }}>
          Sign in or create a free Disposabl account to access and download this app.
        </p>
        <Button
          variant="primary"
          size="md"
          onClick={() => {
            savePendingToken(token)
            setAuthOpen(true)
          }}
        >
          Sign in to access
        </Button>
      </Card>

      {authOpen ? (
        <WebAuthOverlay appName="Disposabl" returnTo={`/share/${encodeURIComponent(token)}`} />
      ) : null}
    </>
  )
}

export default function SharePage() {
  const pathname = usePathname()
  const connection = useWebAuth()
  const [token, setToken] = useState<string>('')

  useEffect(() => {
    if (typeof window === 'undefined') return
    setToken(parseShareTokenFromLocation(window.location.pathname, window.location.search))
  }, [pathname])

  return (
    <>
      <Head>
        <title>Shared app · Disposabl</title>
        <meta name="robots" content="noindex" />
      </Head>
      <ShareShell>
        {!connection ? (
          <Card style={{ padding: 24, gap: 12 }}>
            <h1 className="ds-modal-title" style={{ margin: 0 }}>
              Shared app unavailable
            </h1>
            <p className="ds-modal-lead" style={{ margin: 0 }}>
              Open this link in your browser to continue.
            </p>
          </Card>
        ) : (
          <ShareContent token={token} />
        )}
      </ShareShell>
    </>
  )
}
