import { One } from 'one'
import * as UI from 'one/ui'
import { useState } from 'react'
import { appHealth, type PlatformKey } from '../../lib/types'
import { joinSpeech, useDictation } from '../../lib/useDictation'
import { DictationButton, DictationStatusBar } from '../chat/DictationControls'
import { DisposablMark } from '../design/Brand'
import { Glyph, PlatformIcon, type GlyphName } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'

const STARTER_IDEAS: ReadonlyArray<{
  id: string
  label: string
  icon: GlyphName
  prompt: string
}> = [
  {
    id: 'meals',
    label: 'Meals',
    icon: 'meal',
    prompt:
      'Build a calm weekly meal planner that turns my dinner menu into one smart grocery list',
  },
  {
    id: 'habits',
    label: 'Habits',
    icon: 'flame',
    prompt:
      'Build a minimal daily habit tracker with streaks, pure OLED dark mode, and haptic checkoffs',
  },
  {
    id: 'split',
    label: 'Split',
    icon: 'receipt',
    prompt: 'Build a clean dinner and trip bill splitter with instant shareable links',
  },
  {
    id: 'portfolio',
    label: 'Portfolio',
    icon: 'palette',
    prompt: 'Build a clean personal showcase app with visual project cards and dark mode',
  },
]

const CONSUMER_PLATFORMS: readonly PlatformKey[] = ['web', 'ios', 'android', 'macos']

export function HomeScreen() {
  const { apps, launchPromptInChat, selectApp, setNewAppOpen } = useWorkspace()

  const [draft, setDraft] = useState('')
  const voice = useDictation(setDraft)

  const handleSubmit = () => {
    const spoken = voice.flush()
    const clean = joinSpeech(draft, spoken).trim()
    if (!clean) return
    One.Haptics.impact('medium')
    setDraft('')
    launchPromptInChat(clean, { autoSend: true })
  }

  const recentApps = apps.slice(0, 3)

  return (
    <main
      style={{
        width: '100%',
        maxWidth: 640,
        marginInline: 'auto',
        padding: '20px 18px 80px',
        boxSizing: 'border-box',
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center',
        gap: 18,
      }}
    >
      {/* Calm Centered Invitation */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
          gap: 12,
        }}
      >
        <DisposablMark size={38} />
        <h2
          style={{
            margin: 0,
            fontSize: 26,
            fontWeight: 700,
            letterSpacing: '-0.03em',
            lineHeight: 1.18,
            color: 'var(--ds-ink)',
          }}
        >
          What would you like to build?
        </h2>
      </div>

      {/* Serene Floating Prompt Card */}
      <section aria-label="Start building" style={{ width: '100%' }}>
        <div
          style={{
            backgroundColor: 'var(--ds-surface)',
            border: '1px solid var(--ds-border-strong)',
            borderRadius: 26,
            padding: '14px 16px 12px',
            boxShadow: '0 14px 40px light-dark(rgba(16,26,50,0.06), rgba(0,0,0,0.48))',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <UI.TextArea
            aria-label="What do you want to build?"
            placeholder="Describe an app, tool, or idea…"
            value={draft}
            onValueChange={setDraft}
            style={{
              width: '100%',
              border: 0,
              backgroundColor: 'transparent',
              color: 'var(--ds-ink)',
              fontSize: 16,
              lineHeight: 1.45,
              minHeight: 54,
              maxHeight: 140,
              fontFamily: 'var(--app-font)',
              padding: '2px 2px',
            }}
          />

          <DictationStatusBar
            phase={voice.phase}
            transcript={voice.transcript}
            error={voice.error}
            onCancel={voice.cancel}
            onDismiss={voice.dismiss}
          />

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            {/* Bare authentic native platform logos (zero boxes!) */}
            <div
              aria-hidden="true"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                paddingLeft: 4,
                opacity: 0.72,
              }}
            >
              {CONSUMER_PLATFORMS.map((p) => (
                <PlatformIcon key={p} platform={p} size={16} />
              ))}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <DictationButton phase={voice.phase} size={40} onPress={() => void voice.toggle()} />

              <button
                type="button"
                className="ds-btn"
                aria-label="Start building in chat"
                disabled={!draft.trim() && !voice.transcript.trim()}
                onClick={handleSubmit}
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: 999,
                  backgroundColor: 'var(--ds-inverse)',
                  color: 'var(--ds-inverse-ink)',
                }}
              >
                <Glyph name="send" size={18} />
              </button>
            </div>
          </div>
        </div>

        {/* 4 Whisper-Quiet Starter Pills */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'center',
            gap: 8,
            marginTop: 14,
          }}
        >
          {STARTER_IDEAS.map((idea) => (
            <button
              key={idea.id}
              type="button"
              className="ds-btn"
              aria-label={`Use ${idea.label} starter idea`}
              onClick={() => {
                One.Haptics.selection()
                setDraft(idea.prompt)
              }}
              style={{
                minHeight: 36,
                padding: '0 13px',
                borderRadius: 999,
                backgroundColor: 'var(--ds-surface)',
                border: '1px solid var(--ds-border)',
                color: 'var(--ds-ink-secondary)',
                fontSize: 13,
                fontWeight: 550,
                gap: 6,
              }}
            >
              <Glyph name={idea.icon} size={14} color="var(--ds-ink-muted)" />
              <span>{idea.label}</span>
            </button>
          ))}
        </div>
      </section>

      {/* Minimal Jump-Back-In Row (calm pills, zero clutter) */}
      {recentApps.length > 0 ? (
        <section
          aria-label="Recent apps"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
          }}
        >
          {recentApps.map((app) => {
            const health = appHealth(app.deployments)
            const dotColor =
              health === 'error'
                ? 'var(--ds-error)'
                : health === 'building'
                  ? 'var(--ds-coral-mark)'
                  : 'var(--ds-emerald)'
            return (
              <button
                key={app._id}
                type="button"
                className="ds-btn"
                aria-label={`Open ${app.name} details`}
                onClick={() => {
                  One.Haptics.selection()
                  selectApp(app.slug, true)
                }}
                style={{
                  minHeight: 34,
                  padding: '0 12px',
                  borderRadius: 999,
                  backgroundColor: 'transparent',
                  border: '1px solid var(--ds-border)',
                  color: 'var(--ds-ink-secondary)',
                  fontSize: 12.5,
                  fontWeight: 550,
                  gap: 7,
                }}
              >
                <span
                  className={health === 'building' ? 'ds-pulse' : undefined}
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 999,
                    backgroundColor: dotColor,
                  }}
                />
                <span>{app.name}</span>
              </button>
            )
          })}

          <button
            type="button"
            className="ds-btn"
            aria-label="Create new app"
            onClick={() => {
              One.Haptics.impact('light')
              setNewAppOpen(true)
            }}
            style={{
              width: 34,
              height: 34,
              borderRadius: 999,
              border: '1px dashed var(--ds-border-strong)',
              color: 'var(--ds-ink-muted)',
            }}
          >
            <Glyph name="plus" size={14} />
          </button>
        </section>
      ) : null}
    </main>
  )
}
