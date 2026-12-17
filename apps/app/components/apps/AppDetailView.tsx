import { One } from 'one'
import * as UI from 'one/ui'
import { useState } from 'react'
import {
  formatRelativeTime,
  humanizePreviewSlug,
  type AppDeployment,
  type AppItem,
  type PlatformKey,
} from '../../lib/types'
import { Glyph, PlatformIcon, PlatformStatusGlyph, PreviewStatusIcon } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'
import { AndroidInstallModal, IosInstallModal, QrShareModal } from './InstallModals'
import { LivePreview } from './LivePreview'
import { ProofVideo } from './ProofVideo'

const CONSUMER_PLATFORMS: ReadonlyArray<{ key: PlatformKey; label: string }> = [
  { key: 'web', label: 'Web' },
  { key: 'ios', label: 'iOS' },
  { key: 'android', label: 'Android' },
  { key: 'macos', label: 'macOS' },
]

const DEV_PLATFORMS: ReadonlyArray<{ key: PlatformKey; label: string }> = [
  { key: 'mcp', label: 'MCP' },
  { key: 'api', label: 'API' },
  { key: 'cli', label: 'CLI' },
  { key: 'sdk', label: 'SDK' },
  { key: 'claude-plugin', label: 'Claude' },
  { key: 'codex-plugin', label: 'Codex' },
]

function statusCaption(dep?: AppDeployment): string {
  if (!dep) return 'Add'
  if (dep.status === 'building' || dep.status === 'pending') return 'Building'
  if (dep.status === 'error' || dep.status === 'failed') return 'Fix'
  if (dep.platform === 'web') return 'Live'
  return dep.type === 'ota' ? 'OTA' : 'Ready'
}

export function AppDetailView({
  app,
  embeddedInSplit = false,
}: {
  app: AppItem
  embeddedInSplit?: boolean
}) {
  const { activeAppPreviews, isDemo, deleteApp, selectApp, launchPromptInChat, showToast } =
    useWorkspace()

  const [section, setSection] = useState<'live' | 'previews'>('live')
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
  const [qrOpen, setQrOpen] = useState(false)
  const [devOpen, setDevOpen] = useState(false)
  const [errorInspect, setErrorInspect] = useState<AppDeployment | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const webDep = app.deployments.find((d) => d.platform === 'web')
  const devSurfaces = DEV_PLATFORMS.filter((d) => app.platforms.includes(d.key))

  const handlePlatformClick = (platform: PlatformKey, dep?: AppDeployment, isPreview = false) => {
    One.Haptics.selection()
    if (dep && (dep.status === 'error' || dep.status === 'failed')) {
      setErrorInspect(dep)
      return
    }
    if (!app.platforms.includes(platform) && !isPreview) {
      launchPromptInChat(`Enable ${platform} builds for ${app.name}`, { autoSend: false })
      return
    }
    if (platform === 'ios') {
      setIosModal({ open: true, url: dep?.url, preview: isPreview })
      return
    }
    if (platform === 'android') {
      setAndroidModal({ open: true, url: dep?.url, preview: isPreview })
      return
    }
    if (platform === 'macos') {
      if (dep?.url) {
        void One.Linking.open(dep.url)
      } else {
        showToast('macOS build is still packaging')
      }
      return
    }
    if (dep?.url) {
      void One.Linking.open(dep.url)
    } else {
      showToast('Deployment URL will appear once build finishes')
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

  return (
    <div
      className="ds-app-detail-container"
      style={{
        width: '100%',
        maxWidth: embeddedInSplit ? '100%' : 760,
        marginInline: 'auto',
        padding: embeddedInSplit ? '14px 16px 28px' : '16px 18px 104px',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: 18,
      }}
    >
      {/* Live Preview Stage (omitted when right split pane already renders the live stage above) */}
      {!embeddedInSplit ? (
        <LivePreview
          app={app}
          url={webDep?.url}
          building={webDep?.status === 'building' || webDep?.status === 'pending'}
          isDemo={isDemo}
        />
      ) : null}

      {/* Header + Icon-First Quick Actions */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ minWidth: 0 }}>
          <h2
            style={{
              margin: 0,
              fontSize: embeddedInSplit ? 19 : 24,
              fontWeight: 700,
              letterSpacing: '-0.03em',
              lineHeight: 1.2,
            }}
          >
            {app.name}
          </h2>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              marginTop: 4,
              fontSize: 12.5,
              color: 'var(--ds-ink-muted)',
            }}
          >
            <span>{app.slug}.disposabl.dev</span>
            <span>·</span>
            <span>{formatRelativeTime(app.lastActivityAt)}</span>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="ds-btn ds-primary-pill"
            aria-label={`Update ${app.name} in Chat`}
            onClick={() => launchPromptInChat(`Update ${app.name}: `, { autoSend: false })}
            style={{ minHeight: 38, padding: '0 14px', fontSize: 13 }}
          >
            <Glyph name="chat" size={15} />
            <span>Edit</span>
          </button>

          <button
            type="button"
            className="ds-btn ds-icon-circle-sm"
            aria-label={`Show QR code for ${app.name}`}
            onClick={() => {
              One.Haptics.selection()
              setQrOpen(true)
            }}
          >
            <Glyph name="qr" size={16} />
          </button>

          <button
            type="button"
            className="ds-btn ds-icon-circle-sm"
            aria-label={`Share ${app.name}`}
            onClick={() => {
              const link = webDep?.url || `https://${app.slug}.disposabl.dev`
              void One.Clipboard.setString(link)
              One.Haptics.selection()
              showToast('App link copied', 'success')
            }}
          >
            <Glyph name="share" size={16} />
          </button>

          {devSurfaces.length > 0 ? (
            <button
              type="button"
              className="ds-btn ds-icon-circle-sm"
              aria-label="Toggle AI and developer tools"
              aria-expanded={devOpen}
              onClick={() => {
                One.Haptics.selection()
                setDevOpen((v) => !v)
              }}
              style={
                devOpen
                  ? { backgroundColor: 'var(--ds-inverse)', color: 'var(--ds-inverse-ink)' }
                  : undefined
              }
            >
              <Glyph name="code" size={16} />
            </button>
          ) : null}

          <button
            type="button"
            className="ds-btn ds-icon-circle-sm"
            aria-label={`Delete ${app.name}`}
            onClick={() => setDeleteOpen(true)}
            style={{ color: 'var(--ds-error)' }}
          >
            <Glyph name="trash" size={15} />
          </button>
        </div>
      </div>

      {/* Live | Previews Segmented Switcher */}
      <div
        role="tablist"
        aria-label="App release environment"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          gap: 4,
          padding: 4,
          borderRadius: 999,
          backgroundColor: 'var(--ds-surface-2)',
          border: '1px solid var(--ds-border)',
          maxWidth: 320,
        }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={section === 'live'}
          className="ds-btn"
          onClick={() => {
            One.Haptics.selection()
            setSection('live')
          }}
          style={{
            minHeight: 36,
            borderRadius: 999,
            backgroundColor: section === 'live' ? 'var(--ds-surface)' : 'transparent',
            boxShadow: section === 'live' ? '0 2px 8px rgba(0,0,0,0.08)' : 'none',
            fontSize: 13,
            fontWeight: 650,
            color: section === 'live' ? 'var(--ds-ink)' : 'var(--ds-ink-muted)',
          }}
        >
          <span>Live</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={section === 'previews'}
          className="ds-btn"
          onClick={() => {
            One.Haptics.selection()
            setSection('previews')
          }}
          style={{
            minHeight: 36,
            borderRadius: 999,
            backgroundColor: section === 'previews' ? 'var(--ds-surface)' : 'transparent',
            boxShadow: section === 'previews' ? '0 2px 8px rgba(0,0,0,0.08)' : 'none',
            fontSize: 13,
            fontWeight: 650,
            color: section === 'previews' ? 'var(--ds-ink)' : 'var(--ds-ink-muted)',
            gap: 6,
          }}
        >
          <span>Previews</span>
          {activeAppPreviews.length > 0 ? (
            <span
              style={{
                fontSize: 11,
                fontWeight: 700,
                padding: '1px 6px',
                borderRadius: 999,
                backgroundColor: 'var(--ds-surface-3)',
                color: 'var(--ds-ink)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {activeAppPreviews.length}
            </span>
          ) : null}
        </button>
      </div>

      {/* LIVE TAB: Bare Native Platform Logos + Disposabl Orbiting Ring (ZERO App-Icon Boxes!) */}
      {section === 'live' ? (
        <section
          aria-label="Platforms"
          style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
        >
          <div
            className="ds-release-grid"
            style={{
              paddingBlock: 8,
              borderTop: '1px solid var(--ds-border)',
              borderBottom: '1px solid var(--ds-border)',
            }}
          >
            {CONSUMER_PLATFORMS.map((p) => {
              const dep = app.deployments.find((d) => d.platform === p.key)
              const enabled = app.platforms.includes(p.key)
              const caption = enabled ? statusCaption(dep) : 'Add'
              const captionColor =
                dep?.status === 'error' || dep?.status === 'failed'
                  ? 'var(--ds-error)'
                  : dep?.status === 'building' || dep?.status === 'pending'
                    ? 'var(--ds-coral)'
                    : dep?.status === 'success'
                      ? 'var(--ds-emerald)'
                      : 'var(--ds-ink-muted)'

              return (
                <button
                  key={p.key}
                  type="button"
                  className="ds-btn ds-platform-action"
                  aria-label={`${p.label} — ${caption}`}
                  onClick={() => handlePlatformClick(p.key, dep, false)}
                >
                  <PlatformStatusGlyph
                    platform={p.key}
                    status={enabled ? dep?.status : undefined}
                    type={dep?.type}
                    size={38}
                  />
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 2,
                    }}
                  >
                    <span style={{ fontSize: 13, fontWeight: 650, color: 'var(--ds-ink)' }}>
                      {p.label}
                    </span>
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: captionColor }}>
                      {caption}
                    </span>
                  </div>
                </button>
              )
            })}
          </div>

          {/* Inline Error Inspector if user tapped an errored build */}
          {errorInspect ? (
            <div
              role="alert"
              style={{
                padding: '12px 14px',
                borderRadius: 16,
                backgroundColor: 'var(--ds-error-soft)',
                border: '1px solid var(--ds-error)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ds-error)' }}>
                  {errorInspect.platform.toUpperCase()} build failed
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--ds-ink-secondary)', marginTop: 2 }}>
                  {errorInspect.errorMessage || 'Deployment failed during packaging.'}
                </div>
              </div>
              <button
                type="button"
                className="ds-btn ds-primary-pill"
                onClick={() => {
                  const p = errorInspect.platform
                  setErrorInspect(null)
                  launchPromptInChat(`Fix the ${p} build error for ${app.name}`, { autoSend: true })
                }}
                style={{ minHeight: 34, padding: '0 14px', fontSize: 12.5 }}
              >
                <span>Fix in Chat</span>
              </button>
            </div>
          ) : null}

          {/* Collapsible AI & Dev Surfaces Strip */}
          {devOpen && devSurfaces.length > 0 ? (
            <div
              aria-label="AI and developer tools"
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 10,
                padding: '12px 14px',
                borderRadius: 18,
                backgroundColor: 'var(--ds-surface)',
                border: '1px solid var(--ds-border)',
              }}
            >
              {devSurfaces.map((surface) => (
                <button
                  key={surface.key}
                  type="button"
                  className="ds-btn"
                  aria-label={`Copy ${surface.label} endpoint`}
                  onClick={() => void handleCopyDevCommand(surface.key)}
                  style={{
                    minHeight: 36,
                    padding: '0 12px',
                    borderRadius: 999,
                    backgroundColor: 'var(--ds-surface-2)',
                    border: '1px solid var(--ds-border)',
                    fontSize: 12.5,
                    fontWeight: 600,
                    gap: 7,
                  }}
                >
                  <PlatformIcon platform={surface.key} size={15} />
                  <span>{surface.label}</span>
                  <Glyph name="copy" size={12} color="var(--ds-ink-muted)" />
                </button>
              ))}
            </div>
          ) : null}
        </section>
      ) : (
        /* PREVIEWS TAB */
        <section aria-label="App previews" style={{ display: 'flex', flexDirection: 'column' }}>
          {activeAppPreviews.length === 0 ? (
            <div
              style={{
                padding: '32px 16px',
                textAlign: 'center',
                color: 'var(--ds-ink-muted)',
                fontSize: 13.5,
                borderTop: '1px solid var(--ds-border)',
              }}
            >
              No active previews yet. Ask Chat to try a new feature on a preview branch.
            </div>
          ) : (
            activeAppPreviews.map((prev, idx) => (
              <div
                key={prev._id}
                style={{
                  paddingBlock: 14,
                  borderTop: idx === 0 ? '1px solid var(--ds-border)' : undefined,
                  borderBottom: '1px solid var(--ds-border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <PreviewStatusIcon status={prev.status} size={19} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 14.5, fontWeight: 650, color: 'var(--ds-ink)' }}>
                        {humanizePreviewSlug(prev.previewSlug)}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--ds-ink-muted)', marginTop: 2 }}>
                        {prev.branchId || prev.previewSlug} ·{' '}
                        {formatRelativeTime(prev._creationTime)}
                      </div>
                    </div>
                  </div>

                  {/* Bare platform logos for each preview deployment */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    {prev.deployments.map((dep) => (
                      <button
                        key={dep._id}
                        type="button"
                        className="ds-btn"
                        aria-label={`Open ${dep.platform} preview`}
                        onClick={() => handlePlatformClick(dep.platform, dep, true)}
                        style={{ minWidth: 34, minHeight: 34, borderRadius: 999 }}
                      >
                        <PlatformStatusGlyph
                          platform={dep.platform}
                          status={dep.status}
                          type={dep.type}
                          size={28}
                        />
                      </button>
                    ))}
                  </div>
                </div>

                {prev.verification ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {prev.verification.summary ? (
                      <p
                        style={{
                          margin: 0,
                          fontSize: 13,
                          lineHeight: 1.45,
                          color: 'var(--ds-ink-secondary)',
                        }}
                      >
                        {prev.verification.summary}
                      </p>
                    ) : null}
                    {prev.verification.checks ? (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {typeof prev.verification.checks.checkErrors === 'number' ? (
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              padding: '2px 8px',
                              borderRadius: 999,
                              fontVariantNumeric: 'tabular-nums',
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
                            {prev.verification.checks.checkErrors === 0
                              ? '0 check errors'
                              : `${prev.verification.checks.checkErrors} check errors`}
                          </span>
                        ) : null}
                        {typeof prev.verification.checks.overflows === 'number' ? (
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              padding: '2px 8px',
                              borderRadius: 999,
                              fontVariantNumeric: 'tabular-nums',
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
                            {prev.verification.checks.overflows} overflows
                          </span>
                        ) : null}
                        {typeof prev.verification.checks.verifyPassed === 'number' ? (
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              padding: '2px 8px',
                              borderRadius: 999,
                              fontVariantNumeric: 'tabular-nums',
                              backgroundColor:
                                (prev.verification.checks.verifyFailed ?? 0) === 0
                                  ? 'var(--ds-surface-2)'
                                  : 'var(--ds-error-soft)',
                              color:
                                (prev.verification.checks.verifyFailed ?? 0) === 0
                                  ? 'var(--ds-ink-secondary)'
                                  : 'var(--ds-error)',
                            }}
                          >
                            {prev.verification.checks.verifyPassed} verify pass
                            {(prev.verification.checks.verifyFailed ?? 0) > 0
                              ? ` · ${prev.verification.checks.verifyFailed} fail`
                              : ''}
                          </span>
                        ) : null}
                        {typeof prev.verification.checks.slowFramePct === 'number' ? (
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              padding: '2px 8px',
                              borderRadius: 999,
                              fontVariantNumeric: 'tabular-nums',
                              backgroundColor: 'var(--ds-surface-2)',
                              color: 'var(--ds-ink-secondary)',
                            }}
                          >
                            {prev.verification.checks.slowFramePct}% slow frames
                          </span>
                        ) : null}
                        {typeof prev.verification.checks.consoleErrors === 'number' ? (
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              padding: '2px 8px',
                              borderRadius: 999,
                              fontVariantNumeric: 'tabular-nums',
                              backgroundColor:
                                prev.verification.checks.consoleErrors === 0
                                  ? 'var(--ds-emerald-soft)'
                                  : 'var(--ds-error-soft)',
                              color:
                                prev.verification.checks.consoleErrors === 0
                                  ? 'var(--ds-emerald)'
                                  : 'var(--ds-error)',
                            }}
                          >
                            {prev.verification.checks.consoleErrors} console errors
                          </span>
                        ) : null}
                        {typeof prev.verification.checks.propertyTestsPassed === 'number' ? (
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              padding: '2px 8px',
                              borderRadius: 999,
                              fontVariantNumeric: 'tabular-nums',
                              backgroundColor: 'var(--ds-surface-2)',
                              color: 'var(--ds-ink-secondary)',
                            }}
                          >
                            {prev.verification.checks.propertyTestsPassed} tests
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {prev.proofUrls.length > 0
                  ? (() => {
                      const videos = prev.proofUrls.filter(
                        (p) => p.contentType?.startsWith('video/') || p.device === 'video',
                      )
                      const images = prev.proofUrls.filter(
                        (p) => !p.contentType?.startsWith('video/') && p.device !== 'video',
                      )
                      return (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                          {videos.map((v) => (
                            <ProofVideo key={v.storageId} url={v.url} label={v.label} />
                          ))}
                          {images.length > 0 ? (
                            <UI.MediaViewer
                              items={images.map((p) => ({
                                url: p.url,
                                alt:
                                  p.label ??
                                  `${app.name} ${p.stage ? `${p.stage} ` : ''}${p.device ?? 'preview'} proof`,
                              }))}
                            >
                              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                                {images.map((p, i) => (
                                  <div
                                    key={p.storageId}
                                    style={{
                                      display: 'flex',
                                      flexDirection: 'column',
                                      gap: 4,
                                      width: 88,
                                    }}
                                  >
                                    <UI.MediaViewer.Thumbnail
                                      index={i}
                                      style={{
                                        width: 88,
                                        height: 62,
                                        borderRadius: 10,
                                        overflow: 'hidden',
                                        border: '1px solid var(--ds-border)',
                                        padding: 0,
                                      }}
                                    >
                                      <img
                                        src={p.url}
                                        alt=""
                                        style={{
                                          width: '100%',
                                          height: '100%',
                                          objectFit: 'cover',
                                        }}
                                      />
                                    </UI.MediaViewer.Thumbnail>
                                    {p.stage || p.device || p.label ? (
                                      <span
                                        style={{
                                          fontSize: 10,
                                          fontWeight: 600,
                                          color:
                                            p.stage === 'after'
                                              ? 'var(--ds-emerald)'
                                              : p.stage === 'before'
                                                ? 'var(--ds-ink-muted)'
                                                : 'var(--ds-ink-secondary)',
                                          overflow: 'hidden',
                                          textOverflow: 'ellipsis',
                                          whiteSpace: 'nowrap',
                                        }}
                                      >
                                        {p.label ??
                                          [p.stage?.toUpperCase(), p.device]
                                            .filter(Boolean)
                                            .join(' · ')}
                                      </span>
                                    ) : null}
                                  </div>
                                ))}
                              </div>
                            </UI.MediaViewer>
                          ) : null}
                        </div>
                      )
                    })()
                  : null}
              </div>
            ))
          )}
        </section>
      )}

      {/* Install & Share Modals */}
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
              <UI.Dialog.Title style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                Delete {app.name}?
              </UI.Dialog.Title>
              <div style={{ fontSize: 14, color: 'var(--ds-ink-secondary)', lineHeight: 1.5 }}>
                This removes {app.name} and its cloud deployments from Disposabl.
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
