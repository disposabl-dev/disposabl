import { useState } from 'react'
import { STARTER_IDEAS } from '../../lib/starters'
import { STORE_DOWNLOADS } from '../../lib/storeDownloads'
import { SAMPLE_APPS } from '../../lib/workspaceData'
import { DemoAppCanvas } from '../apps/DemoAppCanvas'
import { PlatformIcon } from '../design/Icons'
import { PublicPageShell } from './PublicPageShell'

const SHOWCASE_APPS = SAMPLE_APPS.filter(
  (app) => app.slug === 'pocket-chef' || app.slug === 'neon-drift',
)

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
  const [showcaseSlug, setShowcaseSlug] = useState<'pocket-chef' | 'neon-drift'>('pocket-chef')

  const showcaseApp =
    SHOWCASE_APPS.find((app) => app.slug === showcaseSlug) ?? SHOWCASE_APPS[0] ?? SAMPLE_APPS[0]

  const handleSubmit = () => {
    const trimmed = prompt.trim()
    if (!trimmed) {
      onOpenStudio()
      return
    }
    onSubmitPrompt(trimmed)
  }

  return (
    <PublicPageShell
      activePage="landing"
      canSignIn={canSignIn}
      onOpenStudio={onOpenStudio}
      onSignIn={onSignIn}
    >
      <section className="ds-pub-hero" aria-label="Start building">
        <h1 className="ds-pub-h1">Describe it. Build it everywhere.</h1>
        <p className="ds-pub-subtitle">
          Turn a plain sentence into a native app, game, or agent for iPhone, Android, Mac, and the
          web.
        </p>
      </section>

      <section className="ds-pub-composer-wrap" aria-label="Prompt composer">
        <div className="ds-pub-composer">
          <textarea
            className="ds-pub-textarea"
            aria-label="Describe what you want to build"
            placeholder="Describe an app, game, or agent…"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                handleSubmit()
              }
            }}
          />
          <div className="ds-pub-composer-bar">
            <span className="ds-pub-targets-note">iPhone · Android · Mac · Web</span>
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

          <div className="ds-pub-stage">
            <div className="ds-pub-device-browser" aria-label={`${showcaseApp.name} on the web`}>
              <div className="ds-pub-browser-bar">
                <div className="ds-pub-browser-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </div>
                <span className="ds-pub-browser-host">{showcaseApp.slug}.disposabl.xyz</span>
              </div>
              <DemoAppCanvas key={`web-${showcaseApp.slug}`} app={showcaseApp} />
            </div>

            <div className="ds-pub-device-phone" aria-label={`${showcaseApp.name} on iPhone`}>
              <div className="ds-pub-phone-screen">
                <div className="ds-pub-phone-island" aria-hidden="true" />
                <DemoAppCanvas key={`ios-${showcaseApp.slug}`} app={showcaseApp} compact />
              </div>
            </div>
          </div>

          <div className="ds-pub-store-quiet" aria-label="Native Disposabl apps">
            <span className="ds-pub-store-label">Native apps for</span>
            {STORE_DOWNLOADS.map((item) => (
              <a key={item.key} href={item.href} className="ds-pub-store-link">
                <PlatformIcon platform={item.key} size={16} />
                <span>{item.cta}</span>
              </a>
            ))}
          </div>
        </section>
      ) : null}
    </PublicPageShell>
  )
}
