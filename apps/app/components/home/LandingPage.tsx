import { useCallback, useEffect, useRef, useState } from 'react'
import { type PendingAttachment } from '../../lib/attachments'
import { hapticImpact, revokePreviewUri } from '../../lib/native'
import { STARTER_IDEAS } from '../../lib/starters'
import { STORE_DOWNLOADS } from '../../lib/storeDownloads'
import type { PlatformKey } from '../../lib/types'
import { joinSpeech, useDictation } from '../../lib/useDictation'
import { cn } from '@disposabl/kit/client/ui/utils'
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
import {
  PUB_H1_CLASS,
  PUB_HERO_CLASS,
  PUB_SUBTITLE_CLASS,
  PublicPageShell,
} from './PublicPageShell'

const SHOWCASE_APPS = SAMPLE_APPS.filter(
  (app) => app.slug === 'snowglobe-3d' || app.slug === 'neon-drift',
)
const DEFAULT_TARGETS: PlatformKey[] = ['web', 'ios', 'android']
const SHOWCASE_SWITCH_CLASS =
  'inline-flex items-center gap-1 p-1 rounded-xl bg-ds-surface-2 border border-ds-border'
const SHOWCASE_TAB_CLASS =
  'min-h-8 px-4 border-0 rounded-lg bg-transparent text-ds-ink-muted font-sans text-[13px] font-medium cursor-pointer transition-[background-color,color] duration-[140ms] ease-ds aria-[pressed=true]:bg-ds-surface aria-[pressed=true]:text-ds-ink aria-[pressed=true]:shadow-ds-sm motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'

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
      <section className={PUB_HERO_CLASS} aria-label="Start building">
        <h1 className={PUB_H1_CLASS}>Build native apps from one prompt</h1>
        <p className={PUB_SUBTITLE_CLASS}>
          Built for 3D apps, games, and agents with Astra 6.3 and Opus 5.6 — ship to iPhone,
          Android, Mac, and web
        </p>
      </section>

      <section
        className="w-full max-w-[680px] mx-auto flex flex-col gap-3"
        aria-label="Prompt composer"
      >
        <div className="rounded-2xl bg-ds-surface border border-ds-border-strong pt-4 px-4 pb-3 shadow-ds-md flex flex-col gap-3 transition-[border-color] duration-[140ms] ease-ds focus-within:border-[light-dark(rgba(16,26,50,0.28),rgba(248,245,239,0.28))] motion-reduce:transition-none">
          {pendingFiles.length > 0 ? (
            <div className="flex flex-wrap gap-2 pb-2">
              {pendingFiles.map((att) => (
                <div
                  key={att.id}
                  className={cn(
                    'relative inline-flex items-center gap-1.5 rounded-xl border border-ds-border bg-ds-surface-2',
                    att.kind === 'image' ? 'p-0' : 'px-2.5 py-1.5',
                  )}
                >
                  {att.kind === 'image' ? (
                    <img
                      src={att.uri}
                      alt={att.filename}
                      className="h-[50px] w-[50px] rounded-[11px] object-cover"
                    />
                  ) : (
                    <>
                      <Glyph name="attach" size={14} />
                      <span className="max-w-[120px] min-w-0 truncate text-xs">{att.filename}</span>
                    </>
                  )}
                  <button
                    type="button"
                    className={cn(
                      'inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-black/72 p-0 text-white select-none transition-colors duration-[140ms] ease-ds active:opacity-80 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus',
                      att.kind === 'image' && 'absolute -top-[5px] -end-[5px]',
                    )}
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
            className="w-full min-h-16 max-h-[180px] resize-none border-0 outline-none focus:outline-none focus-visible:outline-none bg-transparent text-ds-ink text-base leading-normal font-sans placeholder:text-ds-ink-muted"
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
          <div className="flex flex-row flex-wrap items-center justify-between gap-3">
            <AttachTrigger count={pendingFiles.length} onAdd={handleAddFiles} onError={() => {}} />
            <div className="inline-flex items-center gap-2">
              <PlatformTargetsDropdown value={targets} onChange={setTargets} align="end" />
              <DictationButton
                phase={voice.phase}
                quietActive={hasContent}
                size={38}
                onPress={() => void voice.toggle()}
              />
              <button
                type="button"
                className={cn(
                  'inline-flex h-11 w-11 min-h-11 min-w-11 sm:h-[38px] sm:w-[38px] sm:min-h-[38px] sm:min-w-[38px] shrink-0 cursor-pointer items-center justify-center rounded-full border-0 p-0 font-sans select-none transition-colors duration-[140ms] ease-ds active:opacity-80 disabled:cursor-default disabled:opacity-40 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus',
                  hasContent
                    ? 'bg-ds-accent text-ds-accent-ink'
                    : 'bg-[light-dark(rgba(16,26,50,0.07),rgba(248,245,239,0.1))] text-ds-ink-muted',
                )}
                aria-label="Build app from prompt"
                onClick={handleSubmit}
              >
                <Glyph name="send" size={15.5} />
              </button>
            </div>
          </div>
        </div>

        <div
          className="flex flex-row items-center justify-center flex-wrap gap-x-2 gap-y-1"
          role="group"
          aria-label="Starter prompts"
        >
          {STARTER_IDEAS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="inline-flex items-center min-h-9 px-3 rounded-lg border-0 bg-transparent text-ds-ink-secondary text-[13px] font-normal font-sans cursor-pointer transition-[background-color,color] duration-[140ms] ease-ds hover:bg-ds-hover hover:text-ds-ink motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
              onClick={() => setPrompt(item.prompt)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </section>

      {showcaseApp ? (
        <section
          className="w-full max-w-[960px] mx-auto flex flex-col items-center gap-5"
          aria-label="Live cross-platform preview"
        >
          <div className="w-full flex flex-row flex-wrap items-center justify-between gap-3">
            <div className={SHOWCASE_SWITCH_CLASS} role="group" aria-label="Example apps">
              {SHOWCASE_APPS.map((app) => {
                const active = app.slug === showcaseApp.slug
                return (
                  <button
                    key={app.slug}
                    type="button"
                    className={SHOWCASE_TAB_CLASS}
                    aria-pressed={active}
                    onClick={() => setShowcaseSlug(app.slug as 'snowglobe-3d' | 'neon-drift')}
                  >
                    {app.name}
                  </button>
                )
              })}
            </div>

            <div className="inline-flex items-center gap-2 text-xs font-mono text-ds-ink-muted">
              <span className="w-1.5 h-1.5 rounded-full bg-ds-emerald" aria-hidden="true" />
              <span>Tap either screen — state syncs live</span>
            </div>

            <div
              className={`${SHOWCASE_SWITCH_CLASS} md:hidden`}
              role="group"
              aria-label="Preview device"
            >
              <button
                type="button"
                className={SHOWCASE_TAB_CLASS}
                aria-pressed={mobileDevice === 'ios'}
                onClick={() => setMobileDevice('ios')}
              >
                iPhone
              </button>
              <button
                type="button"
                className={SHOWCASE_TAB_CLASS}
                aria-pressed={mobileDevice === 'web'}
                onClick={() => setMobileDevice('web')}
              >
                Web
              </button>
            </div>
          </div>

          <div className="w-full flex flex-col items-center gap-6 md:flex-row md:items-stretch md:justify-center">
            <div
              className="flex w-full flex-[1.5] min-w-0 min-h-[400px] rounded-2xl bg-ds-surface border border-ds-border-strong shadow-ds-md overflow-hidden flex-col data-[mobile-hidden=true]:hidden md:data-[mobile-hidden=true]:flex"
              data-mobile-hidden={mobileDevice !== 'web' ? 'true' : undefined}
              aria-label={`${showcaseApp.name} on the web`}
            >
              <div className="flex items-center justify-center relative h-9 px-4 border-b border-ds-border bg-ds-surface-2 shrink-0">
                <div className="absolute left-4 inline-flex items-center gap-2" aria-hidden="true">
                  <span className="w-2 h-2 rounded-full bg-ds-border-strong" />
                  <span className="w-2 h-2 rounded-full bg-ds-border-strong" />
                  <span className="w-2 h-2 rounded-full bg-ds-border-strong" />
                </div>
                <span className="text-xs font-mono font-normal text-ds-ink-muted">
                  {showcaseApp.slug}.disposabl.dev
                </span>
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
              className="w-[min(312px,100%)] min-h-[400px] rounded-[32px] p-3 bg-[light-dark(#101a32,#181a1e)] border border-ds-border-strong shadow-ds-md flex flex-col shrink-0 data-[mobile-hidden=true]:hidden md:data-[mobile-hidden=true]:flex"
              data-mobile-hidden={mobileDevice !== 'ios' ? 'true' : undefined}
              aria-label={`${showcaseApp.name} on iPhone`}
            >
              <div className="flex-1 min-h-0 rounded-[20px] bg-ds-screen overflow-hidden flex flex-col">
                <div
                  className="w-[68px] h-4 rounded-full bg-[light-dark(#101a32,#000000)] mx-auto mt-2 mb-1 shrink-0"
                  aria-hidden="true"
                />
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

          <div
            className="flex flex-row items-center justify-center flex-wrap gap-x-5 gap-y-2 pt-2"
            aria-label="Native Disposabl apps"
          >
            <span className="text-[13px] text-ds-ink-muted">Native apps for</span>
            {STORE_DOWNLOADS.map((item) => (
              <a
                key={item.key}
                href={item.href}
                className="inline-flex items-center gap-2 min-h-10 no-underline text-sm font-medium text-ds-ink transition-opacity duration-[140ms] ease-ds hover:opacity-72 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
              >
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
