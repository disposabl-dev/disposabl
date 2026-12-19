import { platform } from 'one'
import { Dialog, MediaViewer, Menu } from 'one/ui'
import { lazy, Suspense, useMemo, useState } from 'react'
import { browserInstallUrl, devSurfaceCommand } from '../../lib/appDistribution'
import { copyText, hapticSelection, openExternalUrl } from '../../lib/native'
import {
  formatRelativeTime,
  humanizePreviewSlug,
  type AppDeployment,
  type AppItem,
  type AppPreviewItem,
  type PlatformKey,
} from '../../lib/types'
import { Glyph, PlatformIcon, PreviewStatusIcon } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'
import { LivePreview } from './LivePreview'
import { PlatformStatusChip } from './PlatformStatusChip'
import { ProofVideo } from './ProofVideo'
import { PublishSummaryRow } from './PublishSummaryRow'
import type { StoreKind } from '../../lib/publishingData'

const AndroidInstallModal = lazy(() =>
  import('./InstallModals').then((m) => ({ default: m.AndroidInstallModal })),
)
const IosInstallModal = lazy(() =>
  import('./InstallModals').then((m) => ({ default: m.IosInstallModal })),
)
const QrShareModal = lazy(() =>
  import('./InstallModals').then((m) => ({ default: m.QrShareModal })),
)
const NearbyInstallModal = lazy(() =>
  import('./NearbyInstallModal').then((m) => ({ default: m.NearbyInstallModal })),
)
const PublishModal = lazy(() => import('./PublishModal').then((m) => ({ default: m.PublishModal })))

const IS_STORE_MOBILE = platform === 'ios' || platform === 'android'
const IS_MACOS = platform === 'macos'
const RELEASE_PLATFORMS: readonly PlatformKey[] = ['web', 'ios', 'android', 'macos']
const DEV_PLATFORMS: ReadonlyArray<{ key: PlatformKey; label: string }> = [
  { key: 'mcp', label: 'MCP' },
  { key: 'api', label: 'API' },
  { key: 'cli', label: 'CLI' },
  { key: 'sdk', label: 'SDK' },
  { key: 'claude-plugin', label: 'Claude' },
  { key: 'codex-plugin', label: 'Codex' },
]

function prodRowStatus(deployments: AppDeployment[]): 'published' | 'pending' | 'error' {
  if (deployments.some((d) => d.status === 'building' || d.status === 'pending')) return 'pending'
  if (deployments.some((d) => d.status === 'error' || d.status === 'failed')) return 'error'
  return 'published'
}

function previewRowStatus(
  prev: AppPreviewItem,
): 'published' | 'pending' | 'archived' | 'error' | 'open' {
  if (prev.deployments.some((d) => d.status === 'error' || d.status === 'failed')) return 'error'
  if (
    prev.status === 'pending' ||
    prev.deployments.some((d) => d.status === 'building' || d.status === 'pending')
  )
    return 'pending'
  return prev.status === 'archived' ? 'archived' : 'open'
}

export function AppDetailView({
  app,
  embeddedInSplit = false,
  selectedPreviewUrl,
  onSelectPreviewUrl,
}: {
  app: AppItem
  embeddedInSplit?: boolean
  selectedPreviewUrl?: string | null
  onSelectPreviewUrl?: (url: string | null, label?: string | null) => void
}) {
  const {
    activeTab,
    activeAppPreviews,
    isDemo,
    isAuthenticated,
    deleteApp,
    selectApp,
    launchPromptInChat,
    showToast,
  } = useWorkspace()
  const [expandedPreviewId, setExpandedPreviewId] = useState<string | null>(null)
  const [previewSearch, setPreviewSearch] = useState('')
  const [previewFilter, setPreviewFilter] = useState<'all' | 'open' | 'archived'>('all')
  const [iosModal, setIosModal] = useState<{
    open: boolean
    url?: string
    preview?: boolean
    branchLabel?: string
    siblings?: AppDeployment[]
  }>({
    open: false,
  })
  const [androidModal, setAndroidModal] = useState<{
    open: boolean
    url?: string
    preview?: boolean
    branchLabel?: string
    siblings?: AppDeployment[]
  }>({ open: false })
  const [nearbyModal, setNearbyModal] = useState<{
    open: boolean
    branchLabel?: string
    iosUrl?: string
    androidUrl?: string
    platform?: 'ios' | 'android'
  }>({ open: false })
  const [publishModal, setPublishModal] = useState<{ open: boolean; store: StoreKind }>({
    open: false,
    store: 'apple',
  })
  const [qrOpen, setQrOpen] = useState(false)
  const [devOpen, setDevOpen] = useState(false)
  const [errorInspect, setErrorInspect] = useState<AppDeployment | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const webDep = app.deployments.find((d) => d.platform === 'web')
  const iosDep = app.deployments.find((d) => d.platform === 'ios')
  const androidDep = app.deployments.find((d) => d.platform === 'android')
  const devSurfaces = DEV_PLATFORMS.filter((d) => app.platforms.includes(d.key))
  const canInstallNearby =
    IS_MACOS && (app.platforms.includes('ios') || app.platforms.includes('android'))
  const hasMobileStores = app.platforms.includes('ios') || app.platforms.includes('android')
  const showPreviewControls = activeAppPreviews.length > 5 || Boolean(previewSearch)

  const filteredPreviews = useMemo(() => {
    const q = previewSearch.trim().toLowerCase()
    return activeAppPreviews.filter((p) => {
      if (previewFilter === 'open' && p.status === 'archived') return false
      if (previewFilter === 'archived' && p.status !== 'archived') return false
      return (
        !q ||
        p.previewSlug.toLowerCase().includes(q) ||
        humanizePreviewSlug(p.previewSlug).toLowerCase().includes(q) ||
        (p.branchId ?? '').toLowerCase().includes(q)
      )
    })
  }, [activeAppPreviews, previewFilter, previewSearch])

  const handlePlatformClick = (
    target: PlatformKey,
    dep?: AppDeployment,
    isPreview = false,
    branchLabel?: string,
    siblings?: AppDeployment[],
  ) => {
    hapticSelection()
    if (dep && (dep.status === 'error' || dep.status === 'failed')) return setErrorInspect(dep)
    if (!app.platforms.includes(target) && !isPreview)
      return launchPromptInChat(`Enable ${target} builds for ${app.name}`, { autoSend: false })
    if (target === 'web') {
      if (dep?.url && embeddedInSplit && onSelectPreviewUrl) {
        if (selectedPreviewUrl === dep.url) void openExternalUrl(dep.url)
        else onSelectPreviewUrl(dep.url, isPreview ? (branchLabel ?? 'Preview') : null)
        return
      }
      if (dep?.url) void openExternalUrl(dep.url)
      else showToast('Web URL appears when build finishes')
      return
    }
    if (target === 'ios' || target === 'android') {
      if (IS_STORE_MOBILE) {
        void openExternalUrl(browserInstallUrl(app.slug, target))
        return
      }
      if (target === 'ios')
        setIosModal({ open: true, url: dep?.url, preview: isPreview, branchLabel, siblings })
      else setAndroidModal({ open: true, url: dep?.url, preview: isPreview, branchLabel, siblings })
      return
    }
    if (target === 'macos') {
      if (IS_STORE_MOBILE) void openExternalUrl(browserInstallUrl(app.slug, 'macos'))
      else if (dep?.url) void openExternalUrl(dep.url)
      else showToast('macOS build is packaging')
    }
  }

  const handleCopyDevCommand = async (key: PlatformKey) => {
    await copyText(devSurfaceCommand(app.slug, key))
    hapticSelection()
    showToast('Copied', 'success')
  }

  const handleDelete = async () => {
    if (deleting) return
    setDeleting(true)
    try {
      await deleteApp(app._id)
      setDeleteOpen(false)
      selectApp(null, true)
      showToast(`Deleted ${app.name}`, 'neutral')
    } catch {
      showToast('Could not delete app', 'error')
    } finally {
      setDeleting(false)
    }
  }

  const visibleProdPlatforms = RELEASE_PLATFORMS.filter(
    (key) =>
      !(IS_STORE_MOBILE && key === 'macos') &&
      (app.deployments.some((d) => d.platform === key) || app.platforms.includes(key)),
  )
  const prodSelected = Boolean(
    embeddedInSplit && (!selectedPreviewUrl || (webDep?.url && selectedPreviewUrl === webDep.url)),
  )

  return (
    <div className={`ds-app-detail-container ds-detail-wrap${embeddedInSplit ? ' is-split' : ''}`}>
      {!embeddedInSplit ? (
        <LivePreview
          app={app}
          url={webDep?.url}
          building={webDep?.status === 'building' || webDep?.status === 'pending'}
          isDemo={isDemo}
        />
      ) : null}

      <div className="ds-row-between" style={{ flexWrap: 'wrap' }}>
        <div className="ds-row" style={{ gap: 6, minWidth: 0 }}>
          <span className="ds-eyebrow">Releases</span>
          {activeAppPreviews.length > 0 ? (
            <span
              className="ds-tabular"
              style={{ fontSize: 11, fontWeight: 600, color: 'var(--ds-ink-muted)' }}
            >
              · {1 + activeAppPreviews.length}
            </span>
          ) : null}
        </div>

        <div className="ds-row" style={{ gap: 4, flexShrink: 0 }}>
          {hasMobileStores ? (
            <button
              type="button"
              className="ds-btn ds-secondary-pill"
              aria-label={`Publish ${app.name} to app stores`}
              onClick={() => {
                hapticSelection()
                setPublishModal({
                  open: true,
                  store: app.platforms.includes('ios') ? 'apple' : 'play',
                })
              }}
              style={{ minHeight: 30, padding: '0 10px', fontSize: 12.5, borderRadius: 9 }}
            >
              <Glyph name="share" size={13} />
              <span>Publish</span>
            </button>
          ) : null}

          {!(embeddedInSplit && activeTab === 'chat') ? (
            <button
              type="button"
              className="ds-btn ds-primary-pill"
              aria-label={`Edit ${app.name} in Chat`}
              onClick={() => launchPromptInChat(`Update ${app.name}: `, { autoSend: false })}
              style={{ minHeight: 30, padding: '0 11px', fontSize: 12.5, borderRadius: 9 }}
            >
              <Glyph name="chat" size={13.5} />
              <span>Chat</span>
            </button>
          ) : null}

          {canInstallNearby ? (
            <button
              type="button"
              className="ds-btn ds-secondary-pill"
              aria-label={`Install ${app.name} to nearby device`}
              onClick={() =>
                setNearbyModal({
                  open: true,
                  iosUrl: iosDep?.url,
                  androidUrl: androidDep?.url,
                  platform: app.platforms.includes('ios') ? 'ios' : 'android',
                })
              }
              style={{ minHeight: 30, padding: '0 10px', fontSize: 12.5, borderRadius: 9 }}
            >
              <Glyph name="device-install" size={13.5} />
              <span>Install</span>
            </button>
          ) : null}

          <Menu.Root>
            <Menu.Trigger
              className="ds-btn ds-ghost-icon ds-icon-30"
              aria-label={`More actions for ${app.name}`}
            >
              <Glyph name="more" size={15} />
            </Menu.Trigger>
            <Menu.Popup sideOffset={6} align="end" className="ds-menu-popup">
              <Menu.Item
                className="ds-menu-item"
                onClick={() => {
                  void copyText(webDep?.url || `https://${app.slug}.disposabl.dev`)
                  hapticSelection()
                  showToast('Link copied', 'success')
                }}
              >
                <Glyph name="copy" size={14} color="var(--ds-ink-secondary)" />
                <span>Copy link</span>
              </Menu.Item>
              <Menu.Item
                className="ds-menu-item"
                onClick={() => {
                  hapticSelection()
                  setQrOpen(true)
                }}
              >
                <Glyph name="qr" size={14} color="var(--ds-ink-secondary)" />
                <span>Share QR code</span>
              </Menu.Item>
              {devSurfaces.length > 0 ? (
                <Menu.Item
                  className="ds-menu-item"
                  onClick={() => {
                    hapticSelection()
                    setDevOpen((v) => !v)
                  }}
                >
                  <PlatformIcon platform="mcp" size={14} />
                  <span>{devOpen ? 'Hide agent endpoints' : 'Agent & API endpoints'}</span>
                </Menu.Item>
              ) : null}
              <Menu.Item
                className="ds-menu-item is-danger"
                onClick={() => {
                  hapticSelection()
                  setDeleteOpen(true)
                }}
              >
                <Glyph name="trash" size={14} color="var(--ds-error)" />
                <span>Delete app</span>
              </Menu.Item>
            </Menu.Popup>
          </Menu.Root>
        </div>
      </div>

      {devOpen && devSurfaces.length > 0 ? (
        <div
          aria-label="Developer endpoints"
          className="ds-row"
          style={{ flexWrap: 'wrap', gap: 6, paddingBlock: 4 }}
        >
          {devSurfaces.map((surface) => (
            <button
              key={surface.key}
              type="button"
              className="ds-btn ds-secondary-pill"
              aria-label={`Copy ${surface.label} endpoint`}
              onClick={() => void handleCopyDevCommand(surface.key)}
              style={{ minHeight: 30, padding: '0 10px', borderRadius: 9, fontSize: 12, gap: 6 }}
            >
              <PlatformIcon platform={surface.key} size={13.5} />
              <span>{surface.label}</span>
              <Glyph name="copy" size={11} color="var(--ds-ink-muted)" />
            </button>
          ))}
        </div>
      ) : null}

      {errorInspect ? (
        <div role="alert" className="ds-error-banner">
          <div style={{ minWidth: 0, flex: 1 }}>
            <div
              className="ds-row"
              style={{ gap: 6, fontSize: 12.5, fontWeight: 700, color: 'var(--ds-error)' }}
            >
              <PlatformIcon platform={errorInspect.platform} size={13.5} />
              <span>{errorInspect.platform.toUpperCase()} build failed</span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--ds-ink-secondary)', marginTop: 2 }}>
              {errorInspect.errorMessage || 'Check build logs in Chat.'}
            </div>
          </div>
          <div className="ds-row" style={{ gap: 6 }}>
            <button
              type="button"
              className="ds-btn ds-primary-pill ds-pill-sm"
              onClick={() => {
                const p = errorInspect.platform
                setErrorInspect(null)
                launchPromptInChat(`Fix the ${p} build error for ${app.name}`, { autoSend: true })
              }}
            >
              Fix in Chat
            </button>
            <button
              type="button"
              className="ds-btn ds-ghost-icon"
              aria-label="Dismiss error"
              onClick={() => setErrorInspect(null)}
            >
              <Glyph name="close" size={14} />
            </button>
          </div>
        </div>
      ) : null}

      {showPreviewControls ? (
        <div className="ds-row" style={{ flexWrap: 'wrap' }}>
          <div className="ds-search-box is-sm">
            <Glyph name="search" size={13} color="var(--ds-ink-muted)" />
            <input
              type="search"
              aria-label="Filter previews"
              placeholder="Filter branches…"
              value={previewSearch}
              onChange={(e) => setPreviewSearch(e.target.value)}
              className="ds-search-input"
              style={{ fontSize: 12.5 }}
            />
          </div>
          <div className="ds-row" style={{ gap: 4 }}>
            {(['all', 'open', 'archived'] as const).map((f) => (
              <button
                key={f}
                type="button"
                className="ds-btn ds-filter-chip is-xs"
                aria-pressed={previewFilter === f}
                onClick={() => setPreviewFilter(f)}
              >
                {f}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {hasMobileStores ? (
        <PublishSummaryRow
          app={app}
          isDemo={isDemo}
          isAuthenticated={isAuthenticated}
          onOpenPublish={(initialStore) => {
            hapticSelection()
            setPublishModal({
              open: true,
              store: initialStore ?? (app.platforms.includes('ios') ? 'apple' : 'play'),
            })
          }}
        />
      ) : null}

      <section aria-label="Production and branch previews" className="ds-row-list">
        <div className="ds-release-row" data-selected={prodSelected ? 'true' : undefined}>
          <div className="ds-release-head">
            <button
              type="button"
              className="ds-btn ds-release-btn"
              onClick={() => {
                hapticSelection()
                if (embeddedInSplit && onSelectPreviewUrl)
                  onSelectPreviewUrl(webDep?.url ?? null, null)
                else if (webDep?.url) void openExternalUrl(webDep.url)
              }}
            >
              <PreviewStatusIcon status={prodRowStatus(app.deployments)} size={16} />
              <div className="ds-col" style={{ minWidth: 0, gap: 2 }}>
                <span
                  style={{
                    fontSize: 14,
                    fontWeight: 650,
                    color: 'var(--ds-ink)',
                    letterSpacing: '-0.01em',
                  }}
                >
                  Production
                </span>
                <span className="ds-mono" style={{ fontSize: 11, color: 'var(--ds-ink-muted)' }}>
                  main · {formatRelativeTime(app.lastActivityAt)}
                </span>
              </div>
            </button>
            <div className="ds-row" style={{ gap: 2, flexShrink: 0 }}>
              {visibleProdPlatforms.map((plat) => {
                const dep = app.deployments.find((d) => d.platform === plat)
                return (
                  <PlatformStatusChip
                    key={plat}
                    platform={plat}
                    deployment={dep}
                    ariaLabel={`${plat} production${dep?.status ? ` (${dep.status})` : ''}`}
                    onReadyPress={() =>
                      handlePlatformClick(plat, dep, false, 'Production', app.deployments)
                    }
                    onFixError={(failed) =>
                      launchPromptInChat(`Fix the ${failed.platform} build error for ${app.name}`, {
                        autoSend: true,
                      })
                    }
                  />
                )
              })}
            </div>
          </div>
        </div>

        {filteredPreviews.map((prev) => {
          const prevWeb = prev.deployments.find((d) => d.platform === 'web')
          const prevIos = prev.deployments.find((d) => d.platform === 'ios')
          const prevAndroid = prev.deployments.find((d) => d.platform === 'android')
          const title = humanizePreviewSlug(prev.previewSlug)
          const isSelected = Boolean(
            embeddedInSplit && prevWeb?.url && selectedPreviewUrl === prevWeb.url,
          )
          const hasProof = Boolean(prev.verification || prev.proofUrls.length > 0)
          const isExpanded = expandedPreviewId === prev._id
          const visiblePrevDeps = prev.deployments.filter(
            (d) => !(IS_STORE_MOBILE && d.platform === 'macos'),
          )
          const imgs = prev.proofUrls.filter(
            (p) => !p.contentType?.startsWith('video/') && p.device !== 'video',
          )

          return (
            <div
              key={prev._id}
              className="ds-release-row"
              data-selected={isSelected ? 'true' : undefined}
            >
              <div className="ds-release-head">
                <button
                  type="button"
                  className="ds-btn ds-release-btn"
                  aria-expanded={hasProof ? isExpanded : undefined}
                  onClick={() => {
                    hapticSelection()
                    if (embeddedInSplit && onSelectPreviewUrl && prevWeb?.url)
                      onSelectPreviewUrl(prevWeb.url, title)
                    if (hasProof) setExpandedPreviewId((c) => (c === prev._id ? null : prev._id))
                    else if (!embeddedInSplit && prevWeb?.url) void openExternalUrl(prevWeb.url)
                  }}
                >
                  <PreviewStatusIcon status={previewRowStatus(prev)} size={16} />
                  <div className="ds-col" style={{ minWidth: 0, gap: 2 }}>
                    <span
                      className="ds-truncate"
                      style={{
                        fontSize: 13.5,
                        fontWeight: 600,
                        color: prev.status === 'archived' ? 'var(--ds-ink-muted)' : 'var(--ds-ink)',
                      }}
                    >
                      {title}
                    </span>
                    <div className="ds-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <span
                        className="ds-mono"
                        style={{ fontSize: 11, color: 'var(--ds-ink-muted)' }}
                      >
                        {prev.branchId ?? prev.previewSlug}
                      </span>
                      <span style={{ fontSize: 11, color: 'var(--ds-ink-muted)' }}>
                        · {formatRelativeTime(prev._creationTime)}
                      </span>
                      {prev.proofUrls.length > 0 ? (
                        <span className="ds-proof-pill">Proof</span>
                      ) : null}
                    </div>
                  </div>
                </button>

                <div className="ds-row" style={{ gap: 2, flexShrink: 0 }}>
                  {visiblePrevDeps.map((dep) => (
                    <PlatformStatusChip
                      key={dep._id}
                      platform={dep.platform}
                      deployment={dep}
                      ariaLabel={`Open ${dep.platform} preview for ${title}`}
                      onReadyPress={() =>
                        handlePlatformClick(dep.platform, dep, true, title, prev.deployments)
                      }
                      onFixError={(failed) =>
                        launchPromptInChat(
                          `Fix the ${failed.platform} build error on preview ${prev.previewSlug} for ${app.name}`,
                          { autoSend: true },
                        )
                      }
                    />
                  ))}
                  {IS_MACOS && Boolean(prevIos || prevAndroid) ? (
                    <button
                      type="button"
                      className="ds-btn ds-chip-btn"
                      aria-label={`Install ${title} to nearby device`}
                      onClick={() =>
                        setNearbyModal({
                          open: true,
                          branchLabel: title,
                          iosUrl: prevIos?.url,
                          androidUrl: prevAndroid?.url,
                          platform: prevIos ? 'ios' : 'android',
                        })
                      }
                    >
                      <Glyph name="device-install" size={14.5} color="var(--ds-ink-secondary)" />
                    </button>
                  ) : null}
                </div>
              </div>

              {isExpanded && hasProof ? (
                <div className="ds-proof-drawer">
                  {prev.verification?.summary ? (
                    <p
                      style={{
                        margin: 0,
                        fontSize: 12.5,
                        lineHeight: 1.5,
                        color: 'var(--ds-ink-secondary)',
                      }}
                    >
                      {prev.verification.summary}
                    </p>
                  ) : null}
                  {prev.verification?.checks ? (
                    <div className="ds-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                      {typeof prev.verification.checks.checkErrors === 'number' ? (
                        <span
                          className="ds-check-pill"
                          style={{
                            backgroundColor:
                              prev.verification.checks.checkErrors === 0
                                ? 'var(--ds-emerald-soft)'
                                : 'var(--ds-error-soft)',
                            color:
                              prev.verification.checks.checkErrors === 0
                                ? 'var(--ds-emerald)'
                                : 'var(--ds-error)',
                          }}
                        >
                          {prev.verification.checks.checkErrors} errors
                        </span>
                      ) : null}
                      {typeof prev.verification.checks.overflows === 'number' ? (
                        <span
                          className="ds-check-pill"
                          style={{
                            backgroundColor:
                              prev.verification.checks.overflows === 0
                                ? 'var(--ds-emerald-soft)'
                                : 'var(--ds-amber-soft)',
                            color:
                              prev.verification.checks.overflows === 0
                                ? 'var(--ds-emerald)'
                                : 'var(--ds-amber)',
                          }}
                        >
                          {prev.verification.checks.overflows} overflow
                        </span>
                      ) : null}
                      {typeof prev.verification.checks.verifyPassed === 'number' ? (
                        <span
                          className="ds-check-pill"
                          style={{
                            backgroundColor: 'var(--ds-surface-2)',
                            color: 'var(--ds-ink-secondary)',
                          }}
                        >
                          {prev.verification.checks.verifyPassed} pass
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  {prev.proofUrls.length > 0 ? (
                    <div className="ds-col">
                      {prev.proofUrls
                        .filter((p) => p.contentType?.startsWith('video/') || p.device === 'video')
                        .map((v) => (
                          <ProofVideo key={v.storageId} url={v.url} label={v.label} />
                        ))}
                      {imgs.length > 0 ? (
                        <MediaViewer
                          items={imgs.map((p) => ({
                            url: p.url,
                            alt: p.label ?? `${app.name} ${p.device ?? 'preview'} proof`,
                          }))}
                        >
                          <div className="ds-row" style={{ flexWrap: 'wrap' }}>
                            {imgs.map((p, i) => (
                              <MediaViewer.Thumbnail
                                key={p.storageId}
                                index={i}
                                className="ds-proof-thumb"
                              >
                                <img src={p.url} alt="" />
                              </MediaViewer.Thumbnail>
                            ))}
                          </div>
                        </MediaViewer>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          )
        })}
      </section>

      {IS_MACOS && nearbyModal.open ? (
        <Suspense fallback={null}>
          <NearbyInstallModal
            open
            onOpenChange={(open) => setNearbyModal((s) => ({ ...s, open }))}
            app={app}
            branchLabel={nearbyModal.branchLabel}
            iosUrl={nearbyModal.iosUrl}
            androidUrl={nearbyModal.androidUrl}
            initialPlatform={nearbyModal.platform}
          />
        </Suspense>
      ) : null}
      {iosModal.open ? (
        <Suspense fallback={null}>
          <IosInstallModal
            open
            onOpenChange={(open) => setIosModal((s) => ({ ...s, open }))}
            app={app}
            downloadUrl={iosModal.url}
            previewMode={iosModal.preview}
            onOpenNearby={
              IS_MACOS
                ? () =>
                    setNearbyModal({
                      open: true,
                      branchLabel: iosModal.branchLabel,
                      iosUrl: iosModal.url ?? iosDep?.url,
                      androidUrl:
                        iosModal.siblings?.find((d) => d.platform === 'android')?.url ??
                        androidDep?.url,
                      platform: 'ios',
                    })
                : undefined
            }
            onOpenPublish={(store) => setPublishModal({ open: true, store })}
          />
        </Suspense>
      ) : null}
      {androidModal.open ? (
        <Suspense fallback={null}>
          <AndroidInstallModal
            open
            onOpenChange={(open) => setAndroidModal((s) => ({ ...s, open }))}
            app={app}
            downloadUrl={androidModal.url}
            previewMode={androidModal.preview}
            onOpenNearby={
              IS_MACOS
                ? () =>
                    setNearbyModal({
                      open: true,
                      branchLabel: androidModal.branchLabel,
                      iosUrl:
                        androidModal.siblings?.find((d) => d.platform === 'ios')?.url ??
                        iosDep?.url,
                      androidUrl: androidModal.url ?? androidDep?.url,
                      platform: 'android',
                    })
                : undefined
            }
            onOpenPublish={(store) => setPublishModal({ open: true, store })}
          />
        </Suspense>
      ) : null}
      {qrOpen ? (
        <Suspense fallback={null}>
          <QrShareModal open onOpenChange={setQrOpen} app={app} />
        </Suspense>
      ) : null}
      {publishModal.open ? (
        <Suspense fallback={null}>
          <PublishModal
            open
            onOpenChange={(open) => setPublishModal((s) => ({ ...s, open }))}
            app={app}
            initialStore={publishModal.store}
          />
        </Suspense>
      ) : null}

      {deleteOpen ? (
        <Dialog.Root open onOpenChange={setDeleteOpen}>
          <Dialog.Viewport className="ds-dialog-viewport">
            <Dialog.Backdrop className="ds-dialog-backdrop" />
            <Dialog.Popup className="ds-dialog-popup" aria-label={`Confirm delete ${app.name}`}>
              <Dialog.Title className="ds-modal-title" style={{ fontSize: 17 }}>
                Delete {app.name}?
              </Dialog.Title>
              <div className="ds-modal-lead">Removes {app.name} and all deployments.</div>
              <div className="ds-row" style={{ justifyContent: 'flex-end' }}>
                <Dialog.Close className="ds-btn ds-secondary-pill">Cancel</Dialog.Close>
                <button
                  type="button"
                  className="ds-btn ds-primary-pill"
                  disabled={deleting}
                  onClick={() => void handleDelete()}
                  style={{ backgroundColor: 'var(--ds-error)', color: '#ffffff' }}
                >
                  <span>{deleting ? 'Deleting…' : 'Delete'}</span>
                </button>
              </div>
            </Dialog.Popup>
          </Dialog.Viewport>
        </Dialog.Root>
      ) : null}
    </div>
  )
}
