import { One } from 'one'
import * as UI from 'one/ui'
import { useMemo, useState } from 'react'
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
import { AndroidInstallModal, IosInstallModal, QrShareModal } from './InstallModals'
import { LivePreview } from './LivePreview'
import { NearbyInstallModal } from './NearbyInstallModal'
import { PlatformStatusChip } from './PlatformStatusChip'
import { ProofVideo } from './ProofVideo'

const IS_STORE_MOBILE = One.platform === 'ios' || One.platform === 'android'
const IS_MACOS = One.platform === 'macos'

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
  ) {
    return 'pending'
  }
  if (prev.status === 'archived') return 'archived'
  return 'open'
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
    deleteApp,
    selectApp,
    launchPromptInChat,
    showToast,
  } = useWorkspace()

  const [expandedPreviewId, setExpandedPreviewId] = useState<string | null>(null)
  const [previewSearch, setPreviewSearch] = useState('')
  const [previewFilter, setPreviewFilter] = useState<'all' | 'open' | 'archived'>('all')
  const [iosModal, setIosModal] = useState<{ open: boolean; url?: string; preview?: boolean }>({
    open: false,
  })
  const [androidModal, setAndroidModal] = useState<{
    open: boolean
    url?: string
    preview?: boolean
  }>({
    open: false,
  })
  const [nearbyModal, setNearbyModal] = useState<{
    open: boolean
    branchLabel?: string
    iosUrl?: string
    androidUrl?: string
    platform?: 'ios' | 'android'
  }>({ open: false })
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

  const showPreviewControls = activeAppPreviews.length > 5 || Boolean(previewSearch)

  const filteredPreviews = useMemo(() => {
    const q = previewSearch.trim().toLowerCase()
    return activeAppPreviews.filter((p) => {
      if (previewFilter === 'open' && p.status === 'archived') return false
      if (previewFilter === 'archived' && p.status !== 'archived') return false
      if (!q) return true
      return (
        p.previewSlug.toLowerCase().includes(q) ||
        humanizePreviewSlug(p.previewSlug).toLowerCase().includes(q) ||
        (p.branchId ?? '').toLowerCase().includes(q)
      )
    })
  }, [activeAppPreviews, previewFilter, previewSearch])

  const handlePlatformClick = (
    platform: PlatformKey,
    dep?: AppDeployment,
    isPreview = false,
    branchLabel?: string,
    siblingDeployments?: AppDeployment[],
  ) => {
    One.Haptics.selection()
    if (dep && (dep.status === 'error' || dep.status === 'failed')) {
      setErrorInspect(dep)
      return
    }
    if (!app.platforms.includes(platform) && !isPreview) {
      launchPromptInChat(`Enable ${platform} builds for ${app.name}`, { autoSend: false })
      return
    }
    if (platform === 'web') {
      if (dep?.url && embeddedInSplit && onSelectPreviewUrl) {
        if (selectedPreviewUrl === dep.url) {
          void One.Linking.open(dep.url)
        } else {
          onSelectPreviewUrl(dep.url, isPreview ? (branchLabel ?? 'Preview') : null)
        }
        return
      }
      if (dep?.url) {
        void One.Linking.open(dep.url)
      } else {
        showToast('Web URL appears when build finishes')
      }
      return
    }
    if (platform === 'ios') {
      if (IS_MACOS) {
        const peerAnd = siblingDeployments?.find((d) => d.platform === 'android')?.url
        setNearbyModal({
          open: true,
          branchLabel,
          iosUrl: dep?.url,
          androidUrl: peerAnd,
          platform: 'ios',
        })
        return
      }
      setIosModal({ open: true, url: dep?.url, preview: isPreview })
      return
    }
    if (platform === 'android') {
      if (IS_MACOS) {
        const peerIos = siblingDeployments?.find((d) => d.platform === 'ios')?.url
        setNearbyModal({
          open: true,
          branchLabel,
          iosUrl: peerIos,
          androidUrl: dep?.url,
          platform: 'android',
        })
        return
      }
      setAndroidModal({ open: true, url: dep?.url, preview: isPreview })
      return
    }
    if (platform === 'macos') {
      if (IS_STORE_MOBILE) {
        showToast('Download Mac builds on disposabl.dev')
        return
      }
      if (dep?.url) {
        void One.Linking.open(dep.url)
      } else {
        showToast('macOS build is packaging')
      }
      return
    }
  }

  const handleCopyDevCommand = async (key: PlatformKey) => {
    const map: Record<string, string> = {
      mcp: `https://${app.slug}.disposabl.dev/mcp`,
      api: `https://${app.slug}.disposabl.dev/api`,
      cli: `npx disposabl-cli ${app.slug}`,
      sdk: `bun add @disposabl/${app.slug}`,
      'claude-plugin': `claude mcp add ${app.slug} https://${app.slug}.disposabl.dev/mcp`,
      'codex-plugin': `codex mcp add ${app.slug} https://${app.slug}.disposabl.dev/mcp`,
    }
    const text = map[key] ?? `https://${app.slug}.disposabl.dev`
    await One.Clipboard.setString(text)
    One.Haptics.selection()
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

  const visibleProdPlatforms = RELEASE_PLATFORMS.filter((key) => {
    const dep = app.deployments.find((d) => d.platform === key)
    if (IS_STORE_MOBILE && key === 'macos') return false
    return Boolean(dep) || app.platforms.includes(key)
  })

  const prodSelected = Boolean(
    embeddedInSplit && (!selectedPreviewUrl || (webDep?.url && selectedPreviewUrl === webDep.url)),
  )

  return (
    <div
      className="ds-app-detail-container"
      style={{
        width: '100%',
        maxWidth: embeddedInSplit ? '100%' : 740,
        marginInline: 'auto',
        padding: embeddedInSplit ? '12px 16px 28px' : '16px 18px 96px',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: embeddedInSplit ? 12 : 16,
      }}
    >
      {/* Standalone Live Preview Stage (omitted in right split column which mounts it edge-to-edge above) */}
      {!embeddedInSplit ? (
        <LivePreview
          app={app}
          url={webDep?.url}
          building={webDep?.status === 'building' || webDep?.status === 'pending'}
          isDemo={isDemo}
        />
      ) : null}

      {/* Single-Row Releases Toolbar (NO duplicate PC/title/domain block — LivePreview hero already displays it!) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span
            style={{
              fontSize: 11.5,
              fontWeight: 650,
              letterSpacing: '0.04em',
              textTransform: 'uppercase',
              color: 'var(--ds-ink-muted)',
            }}
          >
            Releases
          </span>
          {activeAppPreviews.length > 0 ? (
            <span
              style={{
                fontSize: 11,
                fontWeight: 600,
                color: 'var(--ds-ink-muted)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              · {1 + activeAppPreviews.length}
            </span>
          ) : null}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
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

          <UI.Menu.Root>
            <UI.Menu.Trigger
              className="ds-btn ds-ghost-icon"
              aria-label={`More actions for ${app.name}`}
              style={{ width: 30, height: 30, minWidth: 30, minHeight: 30 }}
            >
              <Glyph name="more" size={15} />
            </UI.Menu.Trigger>
            <UI.Menu.Popup
              sideOffset={6}
              align="end"
              style={{
                minWidth: 196,
                padding: 5,
                borderRadius: 12,
                backgroundColor: 'var(--ds-elevated)',
                border: '1px solid var(--ds-border-strong)',
                boxShadow: '0 12px 32px rgba(0,0,0,0.22)',
                zIndex: 70,
              }}
            >
              <UI.Menu.Item
                onClick={() => {
                  const link = webDep?.url || `https://${app.slug}.disposabl.dev`
                  void One.Clipboard.setString(link)
                  One.Haptics.selection()
                  showToast('Link copied', 'success')
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 9,
                  padding: '8px 10px',
                  borderRadius: 8,
                  fontSize: 13,
                  color: 'var(--ds-ink)',
                }}
              >
                <Glyph name="copy" size={14} color="var(--ds-ink-secondary)" />
                <span>Copy link</span>
              </UI.Menu.Item>
              <UI.Menu.Item
                onClick={() => {
                  One.Haptics.selection()
                  setQrOpen(true)
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 9,
                  padding: '8px 10px',
                  borderRadius: 8,
                  fontSize: 13,
                  color: 'var(--ds-ink)',
                }}
              >
                <Glyph name="qr" size={14} color="var(--ds-ink-secondary)" />
                <span>Share QR code</span>
              </UI.Menu.Item>
              {devSurfaces.length > 0 ? (
                <UI.Menu.Item
                  onClick={() => {
                    One.Haptics.selection()
                    setDevOpen((v) => !v)
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 9,
                    padding: '8px 10px',
                    borderRadius: 8,
                    fontSize: 13,
                    color: 'var(--ds-ink)',
                  }}
                >
                  <PlatformIcon platform="mcp" size={14} />
                  <span>{devOpen ? 'Hide agent endpoints' : 'Agent & API endpoints'}</span>
                </UI.Menu.Item>
              ) : null}
              <UI.Menu.Item
                onClick={() => {
                  One.Haptics.selection()
                  setDeleteOpen(true)
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 9,
                  padding: '8px 10px',
                  borderRadius: 8,
                  fontSize: 13,
                  color: 'var(--ds-error)',
                }}
              >
                <Glyph name="trash" size={14} color="var(--ds-error)" />
                <span>Delete app</span>
              </UI.Menu.Item>
            </UI.Menu.Popup>
          </UI.Menu.Root>
        </div>
      </div>

      {/* Collapsible Dev / MCP / API Strip */}
      {devOpen && devSurfaces.length > 0 ? (
        <div
          aria-label="Developer endpoints"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 6,
            paddingBlock: 4,
          }}
        >
          {devSurfaces.map((surface) => (
            <button
              key={surface.key}
              type="button"
              className="ds-btn ds-secondary-pill"
              aria-label={`Copy ${surface.label} endpoint`}
              onClick={() => void handleCopyDevCommand(surface.key)}
              style={{
                minHeight: 30,
                padding: '0 10px',
                borderRadius: 9,
                fontSize: 12,
                gap: 6,
              }}
            >
              <PlatformIcon platform={surface.key} size={13.5} />
              <span>{surface.label}</span>
              <Glyph name="copy" size={11} color="var(--ds-ink-muted)" />
            </button>
          ))}
        </div>
      ) : null}

      {/* Inline Error Inspector (only when user clicks a failed platform chip) */}
      {errorInspect ? (
        <div
          role="alert"
          style={{
            padding: '10px 12px',
            borderRadius: 12,
            backgroundColor: 'var(--ds-error-soft)',
            border: '1px solid light-dark(rgba(185,28,46,0.22), rgba(255,107,122,0.28))',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ minWidth: 0, flex: 1 }}>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12.5,
                fontWeight: 700,
                color: 'var(--ds-error)',
              }}
            >
              <PlatformIcon platform={errorInspect.platform} size={13.5} />
              <span>{errorInspect.platform.toUpperCase()} build failed</span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--ds-ink-secondary)', marginTop: 2 }}>
              {errorInspect.errorMessage || 'Check build logs in Chat.'}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="ds-btn ds-primary-pill"
              onClick={() => {
                const p = errorInspect.platform
                setErrorInspect(null)
                launchPromptInChat(`Fix the ${p} build error for ${app.name}`, { autoSend: true })
              }}
              style={{ minHeight: 30, padding: '0 12px', fontSize: 12 }}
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

      {/* Optional Search & Filters (only when >5 previews, matching Disposabl Exact) */}
      {showPreviewControls ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div
            style={{
              flex: 1,
              minWidth: 160,
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              height: 32,
              padding: '0 10px',
              borderRadius: 9,
              backgroundColor: 'var(--ds-surface)',
              border: '1px solid var(--ds-border)',
            }}
          >
            <Glyph name="search" size={13} color="var(--ds-ink-muted)" />
            <input
              type="search"
              aria-label="Filter previews"
              placeholder="Filter branches…"
              value={previewSearch}
              onChange={(e) => setPreviewSearch(e.target.value)}
              style={{
                flex: 1,
                border: 0,
                outline: 'none',
                backgroundColor: 'transparent',
                color: 'var(--ds-ink)',
                fontSize: 12.5,
                fontFamily: 'var(--app-font)',
              }}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {(['all', 'open', 'archived'] as const).map((f) => {
              const active = previewFilter === f
              return (
                <button
                  key={f}
                  type="button"
                  className="ds-btn"
                  aria-pressed={active}
                  onClick={() => setPreviewFilter(f)}
                  style={{
                    height: 28,
                    padding: '0 9px',
                    borderRadius: 999,
                    border: active ? '1px solid transparent' : '1px solid var(--ds-border)',
                    backgroundColor: active ? 'var(--ds-inverse)' : 'transparent',
                    color: active ? 'var(--ds-inverse-ink)' : 'var(--ds-ink-secondary)',
                    fontSize: 11.5,
                    fontWeight: 600,
                    textTransform: 'capitalize',
                  }}
                >
                  {f}
                </button>
              )
            })}
          </div>
        </div>
      ) : null}

      {/* UNIFIED PRODUCTION + PREVIEWS HAIRLINE LIST (Exact Disposabl craft — zero separate tabs, zero nested cards!) */}
      <section aria-label="Production and branch previews" className="ds-row-list">
        {/* ROW 1: Production (main branch) */}
        <div className="ds-release-row" data-selected={prodSelected ? 'true' : undefined}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              minHeight: 54,
              padding: '10px 6px',
              flexWrap: 'wrap',
            }}
          >
            <button
              type="button"
              className="ds-btn"
              onClick={() => {
                One.Haptics.selection()
                if (embeddedInSplit && onSelectPreviewUrl) {
                  onSelectPreviewUrl(webDep?.url ?? null, null)
                } else if (webDep?.url) {
                  void One.Linking.open(webDep.url)
                }
              }}
              style={{
                flex: 1,
                minWidth: 140,
                justifyContent: 'flex-start',
                gap: 10,
                textAlign: 'left',
              }}
            >
              <PreviewStatusIcon status={prodRowStatus(app.deployments)} size={16} />
              <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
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
                <span
                  style={{
                    fontSize: 11,
                    fontFamily: 'var(--app-font-mono)',
                    color: 'var(--ds-ink-muted)',
                  }}
                >
                  main · {formatRelativeTime(app.lastActivityAt)}
                </span>
              </div>
            </button>

            {/* Compact Bare Platform Chips (NO ready sub-icons; Popover tooltip on loading/error!) */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
              {visibleProdPlatforms.map((platform) => {
                const dep = app.deployments.find((d) => d.platform === platform)
                return (
                  <PlatformStatusChip
                    key={platform}
                    platform={platform}
                    deployment={dep}
                    ariaLabel={`${platform} production${dep?.status ? ` (${dep.status})` : ''}`}
                    onReadyPress={() =>
                      handlePlatformClick(platform, dep, false, 'Production', app.deployments)
                    }
                    onFixError={(failedDep) =>
                      launchPromptInChat(
                        `Fix the ${failedDep.platform} build error for ${app.name}`,
                        { autoSend: true },
                      )
                    }
                  />
                )
              })}
            </div>
          </div>
        </div>

        {/* ROWS 2..N: Preview Branches (non-main) unified in the EXACT SAME list */}
        {filteredPreviews.map((prev) => {
          const prevWeb = prev.deployments.find((d) => d.platform === 'web')
          const prevIos = prev.deployments.find((d) => d.platform === 'ios')
          const prevAndroid = prev.deployments.find((d) => d.platform === 'android')
          const title = humanizePreviewSlug(prev.previewSlug)
          const rowStatus = previewRowStatus(prev)
          const isSelected = Boolean(
            embeddedInSplit && prevWeb?.url && selectedPreviewUrl === prevWeb.url,
          )
          const hasProof = Boolean(prev.verification || prev.proofUrls.length > 0)
          const isExpanded = expandedPreviewId === prev._id
          const visiblePrevDeps = prev.deployments.filter(
            (d) => !(IS_STORE_MOBILE && d.platform === 'macos'),
          )
          const hasMobileArtifact = IS_MACOS && Boolean(prevIos || prevAndroid)

          return (
            <div
              key={prev._id}
              className="ds-release-row"
              data-selected={isSelected ? 'true' : undefined}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  minHeight: 54,
                  padding: '10px 6px',
                  flexWrap: 'wrap',
                }}
              >
                <button
                  type="button"
                  className="ds-btn"
                  aria-expanded={hasProof ? isExpanded : undefined}
                  onClick={() => {
                    One.Haptics.selection()
                    if (embeddedInSplit && onSelectPreviewUrl && prevWeb?.url) {
                      onSelectPreviewUrl(prevWeb.url, title)
                    }
                    if (hasProof) {
                      setExpandedPreviewId((curr) => (curr === prev._id ? null : prev._id))
                    } else if (!embeddedInSplit && prevWeb?.url) {
                      void One.Linking.open(prevWeb.url)
                    }
                  }}
                  style={{
                    flex: 1,
                    minWidth: 140,
                    justifyContent: 'flex-start',
                    gap: 10,
                    textAlign: 'left',
                  }}
                >
                  <PreviewStatusIcon status={rowStatus} size={16} />
                  <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span
                      style={{
                        fontSize: 13.5,
                        fontWeight: 600,
                        color: prev.status === 'archived' ? 'var(--ds-ink-muted)' : 'var(--ds-ink)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {title}
                    </span>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        flexWrap: 'wrap',
                      }}
                    >
                      <span
                        style={{
                          fontSize: 11,
                          fontFamily: 'var(--app-font-mono)',
                          color: 'var(--ds-ink-muted)',
                        }}
                      >
                        {prev.branchId ?? prev.previewSlug}
                      </span>
                      <span style={{ fontSize: 11, color: 'var(--ds-ink-muted)' }}>
                        · {formatRelativeTime(prev._creationTime)}
                      </span>
                      {prev.proofUrls.length > 0 ? (
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 600,
                            padding: '1px 6px',
                            borderRadius: 999,
                            backgroundColor: 'var(--ds-emerald-soft)',
                            color: 'var(--ds-emerald)',
                          }}
                        >
                          Proof
                        </span>
                      ) : null}
                    </div>
                  </div>
                </button>

                <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                  {visiblePrevDeps.map((dep) => (
                    <PlatformStatusChip
                      key={dep._id}
                      platform={dep.platform}
                      deployment={dep}
                      ariaLabel={`Open ${dep.platform} preview for ${title}`}
                      onReadyPress={() =>
                        handlePlatformClick(dep.platform, dep, true, title, prev.deployments)
                      }
                      onFixError={(failedDep) =>
                        launchPromptInChat(
                          `Fix the ${failedDep.platform} build error on preview ${prev.previewSlug} for ${app.name}`,
                          { autoSend: true },
                        )
                      }
                    />
                  ))}
                  {hasMobileArtifact ? (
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

              {/* Expandable Proof Media & Verification Checks (clean inline drawer, zero nested boxes) */}
              {isExpanded && hasProof ? (
                <div
                  style={{
                    padding: '2px 6px 14px 32px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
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
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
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
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {prev.proofUrls
                        .filter((p) => p.contentType?.startsWith('video/') || p.device === 'video')
                        .map((v) => (
                          <ProofVideo key={v.storageId} url={v.url} label={v.label} />
                        ))}
                      {(() => {
                        const imgs = prev.proofUrls.filter(
                          (p) => !p.contentType?.startsWith('video/') && p.device !== 'video',
                        )
                        if (imgs.length === 0) return null
                        return (
                          <UI.MediaViewer
                            items={imgs.map((p) => ({
                              url: p.url,
                              alt: p.label ?? `${app.name} ${p.device ?? 'preview'} proof`,
                            }))}
                          >
                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                              {imgs.map((p, i) => (
                                <UI.MediaViewer.Thumbnail
                                  key={p.storageId}
                                  index={i}
                                  style={{
                                    width: 84,
                                    height: 58,
                                    borderRadius: 9,
                                    overflow: 'hidden',
                                    border: '1px solid var(--ds-border)',
                                    padding: 0,
                                  }}
                                >
                                  <img
                                    src={p.url}
                                    alt=""
                                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                  />
                                </UI.MediaViewer.Thumbnail>
                              ))}
                            </div>
                          </UI.MediaViewer>
                        )
                      })()}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          )
        })}
      </section>

      {/* Install, Nearby Signing & Share Modals */}
      {IS_MACOS ? (
        <NearbyInstallModal
          open={nearbyModal.open}
          onOpenChange={(open) => setNearbyModal((s) => ({ ...s, open }))}
          app={app}
          branchLabel={nearbyModal.branchLabel}
          iosUrl={nearbyModal.iosUrl}
          androidUrl={nearbyModal.androidUrl}
          initialPlatform={nearbyModal.platform}
        />
      ) : null}

      <IosInstallModal
        open={iosModal.open}
        onOpenChange={(open) => setIosModal((s) => ({ ...s, open }))}
        app={app}
        downloadUrl={iosModal.url}
        previewMode={iosModal.preview}
      />
      <AndroidInstallModal
        open={androidModal.open}
        onOpenChange={(open) => setAndroidModal((s) => ({ ...s, open }))}
        app={app}
        downloadUrl={androidModal.url}
        previewMode={androidModal.preview}
      />
      <QrShareModal open={qrOpen} onOpenChange={setQrOpen} app={app} />

      {/* Delete Confirmation Dialog */}
      {deleteOpen ? (
        <UI.Dialog.Root open onOpenChange={setDeleteOpen}>
          <UI.Dialog.Backdrop className="ds-dialog-backdrop" />
          <UI.Dialog.Viewport className="ds-dialog-viewport">
            <UI.Dialog.Popup className="ds-dialog-popup" aria-label={`Confirm delete ${app.name}`}>
              <UI.Dialog.Title style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                Delete {app.name}?
              </UI.Dialog.Title>
              <div style={{ fontSize: 13.5, color: 'var(--ds-ink-secondary)', lineHeight: 1.45 }}>
                Removes {app.name} and all deployments.
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <UI.Dialog.Close className="ds-btn ds-secondary-pill">Cancel</UI.Dialog.Close>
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
            </UI.Dialog.Popup>
          </UI.Dialog.Viewport>
        </UI.Dialog.Root>
      ) : null}
    </div>
  )
}
