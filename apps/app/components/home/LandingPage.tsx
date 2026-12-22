import { useCallback, useEffect, useRef, useState } from 'react'
import { type PendingAttachment } from '../../lib/attachments'
import { hapticImpact, revokePreviewUri } from '../../lib/native'
import { STARTER_IDEAS } from '../../lib/starters'
import { STORE_DOWNLOADS } from '../../lib/storeDownloads'
import type { PlatformKey } from '../../lib/types'
import { joinSpeech, useDictation } from '../../lib/useDictation'
import { SAMPLE_APPS } from '../../lib/workspaceData'
import {
  DemoAppCanvas,
  INITIAL_DRIFT_STATE,
  INITIAL_SNOWGLOBE_ITEMS,
  type DemoChecklistItem,
  type DriftLapState,
} from '../apps/DemoAppCanvas'
import { AttachTrigger } from '../chat/AttachTrigger'
import { DictationButton } from '../chat/DictationControls'
import { Glyph, PlatformIcon } from '../design/Icons'
import { PLATFORM_LABELS, PlatformTargetsDropdown } from '../design/PlatformSelector'
import { PublicPageShell } from './PublicPageShell'

const SHOWCASE_APPS = SAMPLE_APPS.filter(
  (app) => app.slug === 'snowglobe-3d' || app.slug === 'neon-drift',
)
const DEFAULT_TARGETS: PlatformKey[] = ['web', 'ios', 'android']

export function LandingPage({
  canSignIn,
  isSignedIn = false,
  onBackToStudio,
  onSignIn,
  onSubmitPrompt,
}: {
  canSignIn: boolean
  isSignedIn?: boolean
  onBackToStudio?: () => void
  onSignIn: () => void
  onSubmitPrompt: (prompt: string, files?: PendingAttachment[]) => void
}) {
  const [prompt, setPrompt] = useState('')
  const [targets, setTargets] = useState<PlatformKey[]>(DEFAULT_TARGETS)
  const [pendingFiles, setPendingFiles] = useState<PendingAttachment[]>([])
  const pendingFilesRef = useRef<PendingAttachment[]>([])
  pendingFilesRef.current = pendingFiles
  const voice = useDictation(setPrompt)
  const [showcaseSlug, setShowcaseSlug] = useState<'snowglobe-3d' | 'neon-drift'>('snowglobe-3d')
  const [mobileDevice, setMobileDevice] = useState<'ios' | 'web'>('ios')

  useEffect(() => {
    return () => {
      for (const att of pendingFilesRef.current) revokePreviewUri(att.uri)
    }
  }, [])

  const handleAddFiles = useCallback((items: PendingAttachment[]) => {
    setPendingFiles((prev) => [...prev, ...items].slice(0, 5))
  }, [])

  // Shared live state between the Web browser and iPhone frames so both update together
  const [sceneItems, setSceneItems] = useState<DemoChecklistItem[]>(() =>
    INITIAL_SNOWGLOBE_ITEMS.map((item) => ({ ...item })),
  )
  const [sceneFilter, setSceneFilter] = useState<'all' | 'open' | 'done'>('all')
  const [driftState, setDriftState] = useState<DriftLapState>(INITIAL_DRIFT_STATE)

  const showcaseApp =
    SHOWCASE_APPS.find((app) => app.slug === showcaseSlug) ?? SHOWCASE_APPS[0] ?? SAMPLE_APPS[0]

  const toggleSceneItem = (id: string) => {
    setSceneItems((prev) => prev.map((it) => (it.id === id ? { ...it, done: !it.done } : it)))
  }

  const livePrompt = voice.phase === 'listening' ? joinSpeech(prompt, voice.transcript) : prompt
  const hasContent = Boolean(livePrompt.trim() || pendingFiles.length > 0)

  const handleSubmit = () => {
    const trimmed = joinSpeech(prompt, voice.flush()).trim()
    if (!trimmed && pendingFiles.length === 0) {
      if (isSignedIn && onBackToStudio) onBackToStudio()
      else onSignIn()
      return
    }
    hapticImpact('medium')
    const isDefault =
      targets.length === DEFAULT_TARGETS.length &&
      DEFAULT_TARGETS.every((key) => targets.includes(key))
    const finalPrompt = isDefault
      ? trimmed
      : trimmed
        ? `${trimmed}\n\nPlatforms: ${targets.map((key) => PLATFORM_LABELS[key]).join(', ')}`
        : `Platforms: ${targets.map((key) => PLATFORM_LABELS[key]).join(', ')}`
    const filesToSend = pendingFiles
    pendingFilesRef.current = []
    setPendingFiles([])
    onSubmitPrompt(finalPrompt, filesToSend)
  }

  return (
    <PublicPageShell
      activePage="landing"
      canSignIn={canSignIn}
      isSignedIn={isSignedIn}
      onBackToStudio={onBackToStudio}
      onSignIn={onSignIn}
    >
      <section className="ds-pub-hero" aria-label="Start building">
        <h1 className="ds-pub-h1">Build native apps from one prompt</h1>
        <p className="ds-pub-subtitle">
          Built for 3D apps, games, and agents with Astra 6.3 and Opus 5.6 — ship to iPhone,
          Android, Mac, and web
        </p>
      </section>

      <section className="ds-pub-composer-wrap" aria-label="Prompt composer">
        <div className="ds-pub-composer">
          {pendingFiles.length > 0 ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, paddingBottom: 8 }}>
              {pendingFiles.map((att) => (
                <div
                  key={att.id}
                  className={`ds-chat-pending-item${att.kind === 'image' ? ' is-img' : ''}`}
                >
                  {att.kind === 'image' ? (
                    <img src={att.uri} alt={att.filename} className="ds-chat-pending-img" />
                  ) : (
                    <>
                      <Glyph name="attach" size={14} />
                      <span className="ds-truncate" style={{ fontSize: 12, maxWidth: 120 }}>
                        {att.filename}
                      </span>
                    </>
                  )}
                  <button
                    type="button"
                    className={`ds-btn ds-chat-pending-rm${att.kind === 'image' ? ' is-img' : ''}`}
                    aria-label={`Remove ${att.filename}`}
                    onClick={() => {
                      revokePreviewUri(att.uri)
                      setPendingFiles((p) => p.filter((x) => x.id !== att.id))
                    }}
                  >
                    <Glyph name="close" size={12} />
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          <textarea
            className="ds-pub-textarea"
            aria-label="Describe what you want to build"
            placeholder={
              voice.phase === 'listening' ? 'Listening…' : 'Describe what you want to build'
            }
            value={livePrompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                handleSubmit()
              }
            }}
          />
          <div className="ds-pub-composer-bar">
            <AttachTrigger count={pendingFiles.length} onAdd={handleAddFiles} onError={() => {}} />
            <div className="ds-pub-composer-actions">
              <PlatformTargetsDropdown value={targets} onChange={setTargets} align="end" />
              <DictationButton
                phase={voice.phase}
                quietActive={hasContent}
                size={38}
                onPress={() => void voice.toggle()}
              />
              <button
                type="button"
                className={`ds-btn ds-chat-send-btn${hasContent ? ' is-ready' : ''}`}
                aria-label="Build app from prompt"
                onClick={handleSubmit}
              >
                <Glyph name="send" size={15.5} />
              </button>
            </div>
          </div>
        </div>

        <div className="ds-pub-starters" role="group" aria-label="Starter prompts">
          {STARTER_IDEAS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="ds-pub-starter-link"
              onClick={() => setPrompt(item.prompt)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </section>

      {showcaseApp ? (
        <section className="ds-pub-showcase" aria-label="Live cross-platform preview">
          <div className="ds-pub-showcase-bar">
            <div className="ds-pub-showcase-switch" role="group" aria-label="Example apps">
              {SHOWCASE_APPS.map((app) => {
                const active = app.slug === showcaseApp.slug
                return (
                  <button
                    key={app.slug}
                    type="button"
                    className="ds-pub-showcase-tab"
                    aria-pressed={active}
                    onClick={() => setShowcaseSlug(app.slug as 'snowglobe-3d' | 'neon-drift')}
                  >
                    {app.name}
                  </button>
                )
              })}
            </div>

            <div className="ds-pub-sync-caption">
              <span className="ds-pub-sync-dot" aria-hidden="true" />
              <span>Tap either screen — state syncs live</span>
            </div>

            <div
              className="ds-pub-showcase-switch ds-pub-mobile-device-switch"
              role="group"
              aria-label="Preview device"
            >
              <button
                type="button"
                className="ds-pub-showcase-tab"
                aria-pressed={mobileDevice === 'ios'}
                onClick={() => setMobileDevice('ios')}
              >
                iPhone
              </button>
              <button
                type="button"
                className="ds-pub-showcase-tab"
                aria-pressed={mobileDevice === 'web'}
                onClick={() => setMobileDevice('web')}
              >
                Web
              </button>
            </div>
          </div>

          <div className="ds-pub-stage">
            <div
              className="ds-pub-device-browser"
              data-mobile-hidden={mobileDevice !== 'web' ? 'true' : undefined}
              aria-label={`${showcaseApp.name} on the web`}
            >
              <div className="ds-pub-browser-bar">
                <div className="ds-pub-browser-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </div>
                <span className="ds-pub-browser-host">{showcaseApp.slug}.disposabl.dev</span>
              </div>
              <DemoAppCanvas
                key={`web-${showcaseApp.slug}`}
                app={showcaseApp}
                items={sceneItems}
                onToggleItem={toggleSceneItem}
                filter={sceneFilter}
                onFilterChange={setSceneFilter}
                driftState={driftState}
                onDriftChange={setDriftState}
              />
            </div>

            <div
              className="ds-pub-device-phone"
              data-mobile-hidden={mobileDevice !== 'ios' ? 'true' : undefined}
              aria-label={`${showcaseApp.name} on iPhone`}
            >
              <div className="ds-pub-phone-screen">
                <div className="ds-pub-phone-island" aria-hidden="true" />
                <DemoAppCanvas
                  key={`ios-${showcaseApp.slug}`}
                  app={showcaseApp}
                  compact
                  items={sceneItems}
                  onToggleItem={toggleSceneItem}
                  filter={sceneFilter}
                  onFilterChange={setSceneFilter}
                  driftState={driftState}
                  onDriftChange={setDriftState}
                />
              </div>
            </div>
          </div>

          <div className="ds-pub-store-quiet" aria-label="Native Disposabl apps">
            <span className="ds-pub-store-label">Native apps for</span>
            {STORE_DOWNLOADS.map((item) => (
              <a key={item.key} href={item.href} className="ds-pub-store-link">
                <PlatformIcon platform={item.key} size={16} monochrome />
                <span>{item.cta}</span>
              </a>
            ))}
          </div>
        </section>
      ) : null}
    </PublicPageShell>
  )
}
