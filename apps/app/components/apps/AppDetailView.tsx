import { platform } from 'one'
import { AlertDialog, MediaViewer, Menu } from 'one/ui'
import { lazy, Suspense, useMemo, useState } from 'react'
import {
  devSurfaceCommand,
  PLATFORM_DISPLAY_NAMES,
  resolveStoreUrl,
} from '../../lib/appDistribution'
import { copyText, hapticNotification, hapticSelection, openExternalUrl } from '../../lib/native'
import { appShareUrl as buildAppShareUrl } from '../../lib/urlSync'
import {
  formatRelativeTime,
  humanizePreviewSlug,
  type AppDeployment,
  type AppItem,
  type AppPreviewItem,
  type PlatformKey,
} from '../../lib/types'
import { AppGlyphTile } from '../design/Brand'
import { Glyph, PlatformIcon, PreviewStatusIcon } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'
import { LivePreview } from './LivePreview'
import { PlatformStatusChip } from './PlatformStatusChip'
import { ProofVideo } from './ProofVideo'
import { DomainsSummaryRow } from '../domains/DomainsSummaryRow'

const QrShareModal = lazy(() =>
  import('./InstallModals').then((m) => ({ default: m.QrShareModal })),
)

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
    resumePreview,
    selectApp,
    launchPromptInChat,
    openInstallSheet,
    openPublishSheet,
    openDomainsSheet,
    openAppSettingsSheet,
    openShareSheet,
    openNearbySheet,
    showToast,
  } = useWorkspace()
  const [expandedPreviewId, setExpandedPreviewId] = useState<string | null>(null)
  const [previewSearch, setPreviewSearch] = useState('')
  const [previewFilter, setPreviewFilter] = useState<'all' | 'open' | 'archived'>('all')
  const [qrOpen, setQrOpen] = useState(false)
  const [devOpen, setDevOpen] = useState(false)
  const [errorInspect, setErrorInspect] = useState<AppDeployment | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [resumingPreviewId, setResumingPreviewId] = useState<string | null>(null)

  const access = app.access ?? 'owner'
  const isOwner = access === 'owner'
  const canWrite = access === 'owner' || access === 'write'
  const visibility = app.visibility ?? 'private'
  const appShareUrl = buildAppShareUrl(app._id)

  const webDep = app.deployments.find((d) => d.platform === 'web')
  const iosDep = app.deployments.find((d) => d.platform === 'ios')
  const androidDep = app.deployments.find((d) => d.platform === 'android')
  const devSurfaces = isOwner ? DEV_PLATFORMS.filter((d) => app.platforms.includes(d.key)) : []
  const canInstallNearby =
    IS_MACOS && (app.platforms.includes('ios') || app.platforms.includes('android'))
  const hasMobileStores =
    isOwner && !app.isV2 && (app.platforms.includes('ios') || app.platforms.includes('android'))
  const visiblePreviews = canWrite ? activeAppPreviews : []
  const showPreviewControls = canWrite && (visiblePreviews.length > 5 || Boolean(previewSearch))

  const filteredPreviews = useMemo(() => {
    if (!canWrite) return []
    const q = previewSearch.trim().toLowerCase()
    return visiblePreviews.filter((p) => {
      if (previewFilter === 'open' && p.status === 'archived') return false
      if (previewFilter === 'archived' && p.status !== 'archived') return false
      return (
        !q ||
        p.previewSlug.toLowerCase().includes(q) ||
        humanizePreviewSlug(p.previewSlug).toLowerCase().includes(q) ||
        (p.branchId ?? '').toLowerCase().includes(q)
      )
    })
  }, [canWrite, previewFilter, previewSearch, visiblePreviews])

  const handleResumePreview = async (prev: AppPreviewItem) => {
    if (resumingPreviewId) return
    hapticSelection()
    setResumingPreviewId(prev._id)
    try {
      await resumePreview(prev._id)
      showToast(`Resumed ${humanizePreviewSlug(prev.previewSlug)}`, 'success')
    } catch (err) {
      const msg =
        err && typeof err === 'object' && 'data' in err && typeof err.data === 'string'
          ? err.data
          : 'Could not resume preview'
      showToast(msg, 'error')
    } finally {
      setResumingPreviewId(null)
    }
  }

  const handlePlatformClick = (
    target: PlatformKey,
    dep?: AppDeployment,
    isPreview = false,
    branchLabel?: string,
    siblings?: AppDeployment[],
  ) => {
    hapticSelection()
    if (dep && (dep.status === 'error' || dep.status === 'failed')) {
      if (canWrite) setErrorInspect(dep)
      return
    }
    if (!app.platforms.includes(target) && !isPreview) {
      if (isOwner)
        launchPromptInChat(`Enable ${target} builds for ${app.name}`, { autoSend: false })
      return
    }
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
        const officialUrl = resolveStoreUrl(app, target, dep?.url)
        if (officialUrl) {
          void openExternalUrl(officialUrl)
        } else if (hasMobileStores) {
          openPublishSheet({ app, store: target === 'ios' ? 'apple' : 'play' })
        } else {
          showToast('Store listing not available yet')
        }
        return
      }
      openInstallSheet({
        app,
        platform: target,
        downloadUrl: dep?.url,
        preview: isPreview,
        branchLabel,
        siblings,
      })
      return
    }
    if (target === 'macos') {
      if (IS_STORE_MOBILE) return
      if (dep?.url) void openExternalUrl(dep.url)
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
  const primaryLiveUrl = (webDep?.status === 'success' ? webDep.url : undefined) ?? app.url
  const platformSummary = visibleProdPlatforms
    .map((k) => PLATFORM_DISPLAY_NAMES[k] ?? k)
    .join(' · ')

  return (
    <div
      className={`ds-app-detail-container ds-detail-wrap${embeddedInSplit ? ' is-split' : ''}${platform === 'android' ? ' is-android' : ''}`}
    >
      {!embeddedInSplit ? (
        <header className="ds-detail-hero">
          <div
            className="ds-row"
            style={{ gap: 14, flex: '1 1 240px', minWidth: 'min(100%, 220px)' }}
          >
            <AppGlyphTile name={app.name} slug={app.slug} iconUrl={app.iconUrl} size={56} />
            <div className="ds-col" style={{ flex: 1, minWidth: 0, gap: 4 }}>
              <div className="ds-row" style={{ gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
                <h2 className="ds-detail-hero-title ds-truncate">{app.name}</h2>
                {access === 'read' ? (
                  <span className="ds-access-badge">Read only</span>
                ) : access === 'write' ? (
                  <span className="ds-access-badge is-write">Collaborator</span>
                ) : visibility === 'public' ? (
                  <span className="ds-access-badge is-public">Public</span>
                ) : visibility === 'unlisted' ? (
                  <span className="ds-access-badge">Unlisted</span>
                ) : null}
              </div>
              <span className="ds-detail-hero-meta ds-truncate">
                {platformSummary ? `${platformSummary} · ` : ''}
                {formatRelativeTime(app.lastActivityAt)}
              </span>
            </div>
          </div>
          <div className="ds-row" style={{ gap: 8, flexShrink: 0, flexWrap: 'wrap' }}>
            {primaryLiveUrl ? (
              <button
                type="button"
                className="ds-btn ds-coral-pill"
                aria-label={`Open ${app.name}`}
                onClick={() => {
                  hapticSelection()
                  void openExternalUrl(primaryLiveUrl)
                }}
              >
                <span>Open</span>
                <Glyph name="external" size={13.5} />
              </button>
            ) : null}
            {isOwner ? (
              <>
                <button
                  type="button"
                  className="ds-btn ds-secondary-pill"
                  aria-label={`Share ${app.name}`}
                  onClick={() => {
                    hapticSelection()
                    openShareSheet({ app })
                  }}
                  style={{ minHeight: 38, padding: '0 14px', borderRadius: 8, fontSize: 13.5 }}
                >
                  <Glyph name="share" size={14} />
                  <span>Share</span>
                </button>
                <button
                  type="button"
                  className={`ds-btn ${primaryLiveUrl ? 'ds-secondary-pill' : 'ds-coral-pill'}`}
                  aria-label={`Edit ${app.name} in Chat`}
                  onClick={() => launchPromptInChat(`Update ${app.name}: `, { autoSend: false })}
                  style={{ minHeight: 38, padding: '0 14px', borderRadius: 8, fontSize: 13.5 }}
                >
                  <Glyph name="chat" size={14} />
                  <span>Edit in Chat</span>
                </button>
                <Menu.Root>
                  <Menu.Trigger
                    className="ds-btn ds-icon-circle-sm"
                    aria-label={`More actions for ${app.name}`}
                  >
                    <Glyph name="more" size={16} />
                  </Menu.Trigger>
                  <Menu.Popup sideOffset={6} align="end" className="ds-menu-popup">
                    <Menu.Item
                      className="ds-menu-item"
                      onClick={() => {
                        hapticSelection()
                        openShareSheet({ app })
                      }}
                    >
                      <Menu.ItemIcon ios={{ name: 'person.2' }}>
                        <Glyph name="share" size={14} color="var(--ds-ink-secondary)" />
                      </Menu.ItemIcon>
                      <span>Share &amp; visibility</span>
                    </Menu.Item>
                    <Menu.Item
                      className="ds-menu-item"
                      onClick={() => {
                        hapticSelection()
                        openAppSettingsSheet({ app })
                      }}
                    >
                      <Menu.ItemIcon ios={{ name: 'gearshape' }}>
                        <Glyph name="settings" size={14} color="var(--ds-ink-secondary)" />
                      </Menu.ItemIcon>
                      <span>App settings</span>
                    </Menu.Item>
                    {!app.isV2 ? (
                      <Menu.Item
                        className="ds-menu-item"
                        onClick={() => {
                          hapticSelection()
                          openDomainsSheet({ app })
                        }}
                      >
                        <Menu.ItemIcon ios={{ name: 'globe' }}>
                          <Glyph name="globe" size={14} color="var(--ds-ink-secondary)" />
                        </Menu.ItemIcon>
                        <span>Custom domains</span>
                      </Menu.Item>
                    ) : null}
                    {hasMobileStores ? (
                      <Menu.Item
                        className="ds-menu-item"
                        onClick={() => {
                          hapticSelection()
                          openPublishSheet({
                            app,
                            store: app.platforms.includes('ios') ? 'apple' : 'play',
                          })
                        }}
                      >
                        <Menu.ItemIcon ios={{ name: 'square.and.arrow.up' }}>
                          <Glyph name="share" size={14} color="var(--ds-ink-secondary)" />
                        </Menu.ItemIcon>
                        <span>Publish to stores</span>
                      </Menu.Item>
                    ) : null}
                    {canInstallNearby ? (
                      <Menu.Item
                        className="ds-menu-item"
                        onClick={() => {
                          hapticSelection()
                          openNearbySheet({
                            app,
                            iosUrl: iosDep?.url,
                            androidUrl: androidDep?.url,
                            platform: app.platforms.includes('ios') ? 'ios' : 'android',
                          })
                        }}
                      >
                        <Menu.ItemIcon ios={{ name: 'iphone.and.arrow.forward' }}>
                          <Glyph name="device-install" size={14} color="var(--ds-ink-secondary)" />
                        </Menu.ItemIcon>
                        <span>Install nearby</span>
                      </Menu.Item>
                    ) : null}
                    <Menu.Item
                      className="ds-menu-item"
                      onClick={() => {
                        void copyText(appShareUrl)
                        hapticSelection()
                        showToast('Link copied', 'success')
                      }}
                    >
                      <Menu.ItemIcon ios={{ name: 'doc.on.doc' }}>
                        <Glyph name="copy" size={14} color="var(--ds-ink-secondary)" />
                      </Menu.ItemIcon>
                      <span>Copy link</span>
                    </Menu.Item>
                    <Menu.Item
                      className="ds-menu-item"
                      onClick={() => {
                        hapticSelection()
                        setQrOpen(true)
                      }}
                    >
                      <Menu.ItemIcon ios={{ name: 'qrcode' }}>
                        <Glyph name="qr" size={14} color="var(--ds-ink-secondary)" />
                      </Menu.ItemIcon>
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
                        <Menu.ItemIcon ios={{ name: 'terminal' }}>
                          <PlatformIcon platform="mcp" size={14} />
                        </Menu.ItemIcon>
                        <span>{devOpen ? 'Hide agent endpoints' : 'Agent & API endpoints'}</span>
                      </Menu.Item>
                    ) : null}
                    <Menu.Separator
                      style={{ height: 1, margin: '4px 6px', backgroundColor: 'var(--ds-border)' }}
                    />
                    <Menu.Item
                      className="ds-menu-item is-danger"
                      onClick={() => {
                        hapticNotification('warning')
                        setDeleteOpen(true)
                      }}
                    >
                      <Menu.ItemIcon ios={{ name: 'trash' }}>
                        <Glyph name="trash" size={14} color="var(--ds-error)" />
                      </Menu.ItemIcon>
                      <span>Delete app</span>
                    </Menu.Item>
                  </Menu.Popup>
                </Menu.Root>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="ds-btn ds-secondary-pill"
                  aria-label={`Copy link for ${app.name}`}
                  onClick={() => {
                    void copyText(appShareUrl)
                    hapticSelection()
                    showToast('Link copied', 'success')
                  }}
                  style={{ minHeight: 38, padding: '0 14px', borderRadius: 8, fontSize: 13.5 }}
                >
                  <Glyph name="copy" size={14} />
                  <span>Copy link</span>
                </button>
                <button
                  type="button"
                  className="ds-btn ds-icon-circle-sm"
                  aria-label={`Share QR code for ${app.name}`}
                  onClick={() => {
                    hapticSelection()
                    setQrOpen(true)
                  }}
                >
                  <Glyph name="qr" size={15} />
                </button>
              </>
            )}
          </div>
        </header>
      ) : null}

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
          <span className="ds-eyebrow">{canWrite ? 'Releases' : 'Downloads'}</span>
          {canWrite && visiblePreviews.length > 0 ? (
            <span
              className="ds-tabular"
              style={{ fontSize: 12, fontWeight: 600, color: 'var(--ds-ink-muted)' }}
            >
              · {1 + visiblePreviews.length}
            </span>
          ) : null}
        </div>

        {embeddedInSplit && isOwner ? (
          <div className="ds-row" style={{ gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              className="ds-btn ds-secondary-pill"
              aria-label={`Share ${app.name}`}
              onClick={() => {
                hapticSelection()
                openShareSheet({ app })
              }}
              style={{ minHeight: 32, padding: '0 10px', fontSize: 12.5, borderRadius: 9 }}
            >
              <Glyph name="share" size={13} />
              <span>Share</span>
            </button>

            {hasMobileStores ? (
              <button
                type="button"
                className="ds-btn ds-secondary-pill"
                aria-label={`Publish ${app.name} to app stores`}
                onClick={() => {
                  hapticSelection()
                  openPublishSheet({
                    app,
                    store: app.platforms.includes('ios') ? 'apple' : 'play',
                  })
                }}
                style={{ minHeight: 32, padding: '0 10px', fontSize: 12.5, borderRadius: 9 }}
              >
                <Glyph name="share" size={13} />
                <span>Publish</span>
              </button>
            ) : null}

            {activeTab !== 'chat' ? (
              <button
                type="button"
                className="ds-btn ds-primary-pill"
                aria-label={`Edit ${app.name} in Chat`}
                onClick={() => launchPromptInChat(`Update ${app.name}: `, { autoSend: false })}
                style={{ minHeight: 32, padding: '0 11px', fontSize: 12.5, borderRadius: 9 }}
              >
                <Glyph name="chat" size={13.5} />
                <span>Chat</span>
              </button>
            ) : null}

            <Menu.Root>
              <Menu.Trigger
                className="ds-btn ds-ghost-icon"
                aria-label={`More actions for ${app.name}`}
                style={{ width: 34, height: 34, minWidth: 34, minHeight: 34 }}
              >
                <Glyph name="more" size={15} />
              </Menu.Trigger>
              <Menu.Popup sideOffset={6} align="end" className="ds-menu-popup">
                <Menu.Item
                  className="ds-menu-item"
                  onClick={() => {
                    hapticSelection()
                    openAppSettingsSheet({ app })
                  }}
                >
                  <Menu.ItemIcon ios={{ name: 'gearshape' }}>
                    <Glyph name="settings" size={14} color="var(--ds-ink-secondary)" />
                  </Menu.ItemIcon>
                  <span>App settings</span>
                </Menu.Item>
                {!app.isV2 ? (
                  <Menu.Item
                    className="ds-menu-item"
                    onClick={() => {
                      hapticSelection()
                      openDomainsSheet({ app })
                    }}
                  >
                    <Menu.ItemIcon ios={{ name: 'globe' }}>
                      <Glyph name="globe" size={14} color="var(--ds-ink-secondary)" />
                    </Menu.ItemIcon>
                    <span>Custom domains</span>
                  </Menu.Item>
                ) : null}
                {canInstallNearby ? (
                  <Menu.Item
                    className="ds-menu-item"
                    onClick={() =>
                      openNearbySheet({
                        app,
                        iosUrl: iosDep?.url,
                        androidUrl: androidDep?.url,
                        platform: app.platforms.includes('ios') ? 'ios' : 'android',
                      })
                    }
                  >
                    <Menu.ItemIcon ios={{ name: 'iphone.and.arrow.forward' }}>
                      <Glyph name="device-install" size={14} color="var(--ds-ink-secondary)" />
                    </Menu.ItemIcon>
                    <span>Install nearby</span>
                  </Menu.Item>
                ) : null}
                <Menu.Item
                  className="ds-menu-item"
                  onClick={() => {
                    void copyText(appShareUrl)
                    hapticSelection()
                    showToast('Link copied', 'success')
                  }}
                >
                  <Menu.ItemIcon ios={{ name: 'doc.on.doc' }}>
                    <Glyph name="copy" size={14} color="var(--ds-ink-secondary)" />
                  </Menu.ItemIcon>
                  <span>Copy link</span>
                </Menu.Item>
                <Menu.Item
                  className="ds-menu-item"
                  onClick={() => {
                    hapticSelection()
                    setQrOpen(true)
                  }}
                >
                  <Menu.ItemIcon ios={{ name: 'qrcode' }}>
                    <Glyph name="qr" size={14} color="var(--ds-ink-secondary)" />
                  </Menu.ItemIcon>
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
                    <Menu.ItemIcon ios={{ name: 'terminal' }}>
                      <PlatformIcon platform="mcp" size={14} />
                    </Menu.ItemIcon>
                    <span>{devOpen ? 'Hide agent endpoints' : 'Agent & API endpoints'}</span>
                  </Menu.Item>
                ) : null}
                <Menu.Separator
                  style={{ height: 1, margin: '4px 6px', backgroundColor: 'var(--ds-border)' }}
                />
                <Menu.Item
                  className="ds-menu-item is-danger"
                  onClick={() => {
                    hapticNotification('warning')
                    setDeleteOpen(true)
                  }}
                >
                  <Menu.ItemIcon ios={{ name: 'trash' }}>
                    <Glyph name="trash" size={14} color="var(--ds-error)" />
                  </Menu.ItemIcon>
                  <span>Delete app</span>
                </Menu.Item>
              </Menu.Popup>
            </Menu.Root>
          </div>
        ) : null}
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
              style={{ gap: 6, fontSize: 12.5, fontWeight: 600, color: 'var(--ds-error)' }}
            >
              <PlatformIcon platform={errorInspect.platform} size={13.5} />
              <span>
                {(
                  {
                    web: 'Web',
                    ios: 'iOS',
                    android: 'Android',
                    macos: 'Mac',
                    windows: 'Windows',
                    linux: 'Linux',
                    api: 'API',
                    mcp: 'MCP',
                    cli: 'CLI',
                    sdk: 'SDK',
                    'claude-plugin': 'Claude plugin',
                    'codex-plugin': 'Codex plugin',
                  } as Record<string, string>
                )[errorInspect.platform] ?? errorInspect.platform}{' '}
                build failed
              </span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--ds-ink-secondary)', marginTop: 2 }}>
              {errorInspect.errorMessage || 'Check build logs in Chat.'}
            </div>
          </div>
          <div className="ds-row" style={{ gap: 6 }}>
            {isOwner ? (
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
            ) : null}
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
              placeholder="Filter branches"
              value={previewSearch}
              onChange={(e) => setPreviewSearch(e.target.value)}
              className="ds-search-input"
              style={{ fontSize: 12.5 }}
            />
          </div>
          <div className="ds-row" style={{ gap: 4 }}>
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'open', label: 'Open' },
                { id: 'archived', label: 'Archived' },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                className="ds-btn ds-filter-chip is-xs"
                aria-pressed={previewFilter === f.id}
                onClick={() => setPreviewFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <DomainsSummaryRow
        app={app}
        isDemo={isDemo}
        isAuthenticated={isAuthenticated}
        onOpenDomains={() => {
          hapticSelection()
          openDomainsSheet({ app })
        }}
      />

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
                    fontWeight: 600,
                    color: 'var(--ds-ink)',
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
                    onFixError={
                      isOwner
                        ? (failed) =>
                            launchPromptInChat(
                              `Fix the ${failed.platform} build error for ${app.name}`,
                              {
                                autoSend: true,
                              },
                            )
                        : undefined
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
                  {prev.status === 'archived' && app.isV2 ? (
                    <button
                      type="button"
                      className="ds-btn ds-secondary-pill"
                      disabled={resumingPreviewId === prev._id}
                      onClick={() => void handleResumePreview(prev)}
                      style={{ minHeight: 30, padding: '0 10px', fontSize: 12, borderRadius: 8 }}
                    >
                      {resumingPreviewId === prev._id ? 'Resuming…' : 'Resume'}
                    </button>
                  ) : null}
                  {visiblePrevDeps.map((dep) => (
                    <PlatformStatusChip
                      key={dep._id}
                      platform={dep.platform}
                      deployment={dep}
                      ariaLabel={`Open ${dep.platform} preview for ${title}`}
                      onReadyPress={() =>
                        handlePlatformClick(dep.platform, dep, true, title, prev.deployments)
                      }
                      onFixError={
                        isOwner
                          ? (failed) =>
                              launchPromptInChat(
                                `Fix the ${failed.platform} build error on preview ${prev.previewSlug} for ${app.name}`,
                                { autoSend: true },
                              )
                          : undefined
                      }
                    />
                  ))}
                  {IS_MACOS && Boolean(prevIos || prevAndroid) ? (
                    <button
                      type="button"
                      className="ds-btn ds-chip-btn"
                      aria-label={`Install ${title} to nearby device`}
                      onClick={() =>
                        openNearbySheet({
                          app,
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
                  {prev.verification?.checks || prev.verification?.commitSha ? (
                    <div className="ds-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      {prev.verification?.checks
                        ? (() => {
                            const c = prev.verification.checks
                            const issues =
                              (c.checkErrors ?? 0) +
                              (c.overflows ?? 0) +
                              (c.verifyFailed ?? 0) +
                              (c.consoleErrors ?? 0) +
                              (c.p0Count ?? 0) +
                              (c.propertyTestsFailed ?? 0) +
                              (c.assertionsFailed ?? 0)
                            const score = prev.verification.confidenceScore
                            const label =
                              issues > 0
                                ? `${issues} ${issues === 1 ? 'issue' : 'issues'}`
                                : typeof score === 'number'
                                  ? `Verified ${score}/100`
                                  : 'Checked'
                            return (
                              <span
                                className="ds-check-pill"
                                style={{
                                  backgroundColor:
                                    issues === 0
                                      ? 'var(--ds-emerald-soft)'
                                      : 'var(--ds-amber-soft)',
                                  color: issues === 0 ? 'var(--ds-emerald)' : 'var(--ds-amber)',
                                }}
                              >
                                {label}
                              </span>
                            )
                          })()
                        : null}
                      {typeof prev.verification?.checks?.designScore === 'number' ? (
                        <span className="ds-check-pill">
                          Design {prev.verification.checks.designScore}/100
                        </span>
                      ) : null}
                      {prev.verification?.commitSha ? (
                        <span className="ds-check-pill">
                          {prev.verification.commitSha.slice(0, 7)}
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
                          items={imgs.map((p, i) => ({
                            id: p.storageId || `${p.url}-${i}`,
                            url: p.url,
                            alt: p.label ?? `${app.name} ${p.device ?? 'preview'} proof`,
                          }))}
                        >
                          <div className="ds-row" style={{ flexWrap: 'wrap' }}>
                            {imgs.map((p, i) => (
                              <MediaViewer.Thumbnail
                                key={p.storageId || `${p.url}-${i}`}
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

      {qrOpen ? (
        <Suspense fallback={null}>
          <QrShareModal open onOpenChange={setQrOpen} app={app} />
        </Suspense>
      ) : null}

      <AlertDialog.Root
        open={deleteOpen}
        onOpenChange={(next) => {
          if (!deleting) setDeleteOpen(next)
        }}
      >
        <AlertDialog.Viewport className="ds-dialog-viewport">
          <AlertDialog.Backdrop forceRender className="ds-dialog-backdrop" />
          <AlertDialog.Popup className="ds-dialog-popup" aria-label={`Confirm delete ${app.name}`}>
            <AlertDialog.Title className="ds-modal-title" style={{ fontSize: 17 }}>
              Delete {app.name}?
            </AlertDialog.Title>
            <AlertDialog.Description className="ds-modal-lead">
              This permanently removes {app.name} and its deployments.
            </AlertDialog.Description>
            <div className="ds-row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <AlertDialog.Close cancel className="ds-btn ds-secondary-pill" disabled={deleting}>
                Cancel
              </AlertDialog.Close>
              <button
                type="button"
                className="ds-btn ds-primary-pill"
                disabled={deleting}
                onClick={() => void handleDelete()}
                style={{
                  backgroundColor: 'var(--ds-error)',
                  color: 'light-dark(#ffffff, #190709)',
                }}
              >
                <span>{deleting ? 'Deleting…' : 'Delete'}</span>
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Viewport>
      </AlertDialog.Root>
    </div>
  )
}
