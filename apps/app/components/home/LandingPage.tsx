import { useState } from 'react'
import { STARTER_IDEAS } from '../../lib/starters'
import { STORE_DOWNLOADS } from '../../lib/storeDownloads'
import type { PlatformKey } from '../../lib/types'
import { SAMPLE_APPS } from '../../lib/workspaceData'
import {
  DemoAppCanvas,
  INITIAL_CHEF_ITEMS,
  INITIAL_DRIFT_STATE,
  type DemoChecklistItem,
  type DriftLapState,
} from '../apps/DemoAppCanvas'
import { PlatformIcon } from '../design/Icons'
import { PLATFORM_LABELS, PlatformTargetsDropdown } from '../design/PlatformSelector'
import { PublicPageShell } from './PublicPageShell'

const SHOWCASE_APPS = SAMPLE_APPS.filter(
  (app) => app.slug === 'pocket-chef' || app.slug === 'neon-drift',
)
const DEFAULT_TARGETS: PlatformKey[] = ['web', 'ios', 'android']

export function LandingPage({
  canSignIn,
  onOpenStudio,
  onSignIn,
  onSubmitPrompt,
}: {
  canSignIn: boolean
  onOpenStudio: () => void
  onSignIn: () => void
  onSubmitPrompt: (prompt: string) => void
}) {
  const [prompt, setPrompt] = useState('')
  const [targets, setTargets] = useState<PlatformKey[]>(DEFAULT_TARGETS)
  const [showcaseSlug, setShowcaseSlug] = useState<'pocket-chef' | 'neon-drift'>('pocket-chef')
  const [mobileDevice, setMobileDevice] = useState<'ios' | 'web'>('ios')

  // Shared live state between the Web browser and iPhone frames so both update together
  const [chefItems, setChefItems] = useState<DemoChecklistItem[]>(() =>
    INITIAL_CHEF_ITEMS.map((item) => ({ ...item })),
  )
  const [chefFilter, setChefFilter] = useState<'all' | 'open' | 'done'>('all')
  const [driftState, setDriftState] = useState<DriftLapState>(INITIAL_DRIFT_STATE)

  const showcaseApp =
    SHOWCASE_APPS.find((app) => app.slug === showcaseSlug) ?? SHOWCASE_APPS[0] ?? SAMPLE_APPS[0]

  const toggleChefItem = (id: string) => {
    setChefItems((prev) => prev.map((it) => (it.id === id ? { ...it, done: !it.done } : it)))
  }

  const handleSubmit = () => {
    const trimmed = prompt.trim()
    if (!trimmed) {
      onOpenStudio()
      return
    }
    const isDefault =
      targets.length === DEFAULT_TARGETS.length &&
      DEFAULT_TARGETS.every((key) => targets.includes(key))
    const finalPrompt = isDefault
      ? trimmed
      : `${trimmed}\n\nPlatforms: ${targets.map((key) => PLATFORM_LABELS[key]).join(', ')}`
    onSubmitPrompt(finalPrompt)
  }

  return (
    <PublicPageShell
      activePage="landing"
      canSignIn={canSignIn}
      onOpenStudio={onOpenStudio}
      onSignIn={onSignIn}
    >
      <section className="ds-pub-hero" aria-label="Start building">
        <h1 className="ds-pub-h1">Build native apps from one prompt</h1>
        <p className="ds-pub-subtitle">
          Describe an app, game, or agent and ship it to iPhone, Android, Mac, and the web
        </p>
      </section>

      <section className="ds-pub-composer-wrap" aria-label="Prompt composer">
        <div className="ds-pub-composer">
          <textarea
            className="ds-pub-textarea"
            aria-label="Describe what you want to build"
            placeholder="Describe what you want to build"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                handleSubmit()
              }
            }}
          />
          <div className="ds-pub-composer-bar">
            <PlatformTargetsDropdown value={targets} onChange={setTargets} />
            <div className="ds-pub-composer-actions">
              <button
                type="button"
                className="ds-pub-send-btn"
                aria-label="Build app from prompt"
                onClick={handleSubmit}
              >
                Build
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
                    onClick={() => setShowcaseSlug(app.slug as 'pocket-chef' | 'neon-drift')}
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
                items={chefItems}
                onToggleItem={toggleChefItem}
                filter={chefFilter}
                onFilterChange={setChefFilter}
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
                  items={chefItems}
                  onToggleItem={toggleChefItem}
                  filter={chefFilter}
                  onFilterChange={setChefFilter}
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
