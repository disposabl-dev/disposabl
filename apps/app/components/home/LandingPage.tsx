import { useState } from 'react'
import { STORE_DOWNLOADS } from '../../lib/storeDownloads'
import { Glyph, PlatformIcon, type GlyphName } from '../design/Icons'
import { PublicPageShell } from './PublicPageShell'

const STARTERS: ReadonlyArray<{ label: string; icon: GlyphName; prompt: string }> = [
  {
    label: 'Secret Santa',
    icon: 'gift',
    prompt:
      'Build a Secret Santa exchange app with wishlists, budgets, and secret match drawing for iOS, Android, and Web.',
  },
  {
    label: 'Habit Tracker',
    icon: 'flame',
    prompt: 'Build a daily habit tracker with streaks, reminders, and clean dark/light mode.',
  },
  {
    label: 'Expense Agent',
    icon: 'receipt',
    prompt: 'Build a shared trip expense splitter with receipt logging and an MCP server.',
  },
  {
    label: 'Arcade Game',
    icon: 'play',
    prompt: 'Build a 60 FPS arcade game with touch controls and a high-score leaderboard.',
  },
]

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
        <h1 className="ds-pub-h1">What do you want to build?</h1>
        <p className="ds-pub-subtitle">
          Build native apps, games, and AI agents for Web, iOS, Android, and Mac.
        </p>
      </section>

      <section className="ds-pub-composer-wrap" aria-label="Prompt composer">
        <div className="ds-pub-composer">
          <textarea
            className="ds-pub-textarea"
            aria-label="Describe what you want to build"
            placeholder="Describe an app, game, or AI agent…"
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
            <div
              className="ds-pub-plat-icons"
              aria-label="Targets Web, iOS, Android, Mac, API, MCP, CLI, SDK, Claude, and Codex"
            >
              <PlatformIcon platform="web" size={15} />
              <PlatformIcon platform="ios" size={15} />
              <PlatformIcon platform="android" size={15} />
              <PlatformIcon platform="macos" size={15} />
              <PlatformIcon platform="api" size={15} />
              <PlatformIcon platform="mcp" size={15} />
              <PlatformIcon platform="cli" size={15} />
              <PlatformIcon platform="sdk" size={15} />
              <PlatformIcon platform="claude-plugin" size={15} />
              <PlatformIcon platform="codex-plugin" size={15} />
            </div>
            <button
              type="button"
              className="ds-pub-send-btn"
              aria-label="Build prompt"
              onClick={handleSubmit}
            >
              <span>{prompt.trim() ? 'Build' : 'Start'}</span>
              <Glyph name="send" size={13} />
            </button>
          </div>
        </div>

        <div className="ds-pub-starters" role="group" aria-label="Starter prompts">
          {STARTERS.map((item) => (
            <button
              key={item.label}
              type="button"
              className="ds-pub-starter-chip"
              onClick={() => setPrompt(item.prompt)}
            >
              <Glyph name={item.icon} size={13.5} />
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="ds-pub-store-strip" aria-label="Download Disposabl apps">
        {STORE_DOWNLOADS.map((item) => (
          <a key={item.key} href={item.href} className="ds-pub-store-btn">
            <PlatformIcon platform={item.key} size={18} />
            <span>{item.cta}</span>
            <Glyph name="external" size={12.5} color="light-dark(#71717a, #a1a1aa)" />
          </a>
        ))}
      </section>
    </PublicPageShell>
  )
}
