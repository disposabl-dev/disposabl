import { One, useSafeAreaInsets } from 'one'
import * as UI from 'one/ui'
import { useState } from 'react'
import { appHealth, formatRelativeTime, type PlatformKey } from '../../lib/types'
import { joinSpeech, useDictation } from '../../lib/useDictation'
import { DictationButton, DictationStatusBar } from '../chat/DictationControls'
import { AppGlyphTile, DisposablInlineLoader } from '../design/Brand'
import { Glyph, PlatformIcon, type GlyphName } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'
import { FactorySetupCard } from './FactorySetupCard'

const STARTER_RECIPES: ReadonlyArray<{
  id: string
  title: string
  kind: 'App' | 'Game' | 'Agent'
  icon: GlyphName
  targets: PlatformKey[]
  prompt: string
}> = [
  {
    id: 'secret-santa',
    title: 'Secret Santa',
    kind: 'App',
    icon: 'gift',
    targets: ['web', 'ios', 'android'],
    prompt:
      'Build a Secret Santa holiday exchange app where friends join via link, add wishlists, set budgets, and draw matches secretly.',
  },
  {
    id: 'neon-drift',
    title: 'Holiday Arcade',
    kind: 'Game',
    icon: 'flame',
    targets: ['web', 'ios', 'android'],
    prompt:
      'Build a smooth 60 FPS snowy downhill arcade game with touch controls, ghost replays, and a family leaderboard.',
  },
  {
    id: 'holiday-menu',
    title: 'Holiday Menu',
    kind: 'App',
    icon: 'meal',
    targets: ['web', 'ios', 'android'],
    prompt:
      'Build a calm Christmas dinner planner where family members claim dishes, share recipes, and track oven prep timers with a smart grocery list.',
  },
  {
    id: 'inbox-agent',
    title: 'Expense Agent',
    kind: 'Agent',
    icon: 'terminal',
    targets: ['web', 'mcp', 'claude-plugin'],
    prompt:
      'Build a shared trip & receipt expense agent with a clean web dashboard, MCP server, and Claude plugin that logs and splits bills automatically.',
  },
]

const CONSUMER_PLATFORMS: ReadonlyArray<{ key: PlatformKey; label: string; locked?: boolean }> = [
  { key: 'web', label: 'Web', locked: true },
  { key: 'ios', label: 'iOS' },
  { key: 'android', label: 'Android' },
  { key: 'macos', label: 'Mac' },
]

const AGENT_PLATFORMS: ReadonlyArray<{ key: PlatformKey; label: string }> = [
  { key: 'mcp', label: 'MCP' },
  { key: 'api', label: 'API' },
  { key: 'cli', label: 'CLI' },
  { key: 'sdk', label: 'SDK' },
  { key: 'claude-plugin', label: 'Claude' },
  { key: 'codex-plugin', label: 'Codex' },
]

export function HomeScreen() {
  const { apps, launchPromptInChat, selectApp, setActiveTab } = useWorkspace()

  const [draft, setDraft] = useState('')
  const [targets, setTargets] = useState<PlatformKey[]>(['web', 'ios', 'android'])
  const [showAgentTargets, setShowAgentTargets] = useState(false)
  const voice = useDictation(setDraft)
  const insets =
    typeof useSafeAreaInsets === 'function'
      ? useSafeAreaInsets()
      : { top: 0, right: 0, bottom: 0, left: 0 }
  const duoRightPad =
    One.platform === 'ios' && insets.right >= 12 ? Math.max(60, insets.right + 44) : 18

  const toggleTarget = (key: PlatformKey) => {
    if (key === 'web') return
    One.Haptics.selection()
    setTargets((prev) => (prev.includes(key) ? prev.filter((p) => p !== key) : [...prev, key]))
  }

  const handleSubmit = () => {
    const spoken = voice.flush()
    const clean = joinSpeech(draft, spoken).trim()
    if (!clean) return
    One.Haptics.impact('medium')
    const targetSuffix =
      targets.length > 1
        ? ` (target platforms: ${targets.map((p) => (p === 'ios' ? 'iOS & iPhone Duo' : p)).join(', ')})`
        : ''
    setDraft('')
    launchPromptInChat(`${clean}${targetSuffix}`, { autoSend: true })
  }

  const canSubmit = Boolean(draft.trim() || voice.transcript.trim())
  const recentApps = apps.slice(0, 5)
  const activeAgentCount = AGENT_PLATFORMS.filter((p) => targets.includes(p.key)).length

  return (
    <main
      className="ds-scroll-pad"
      style={{
        width: '100%',
        maxWidth: 680,
        marginInline: 'auto',
        paddingTop: 22,
        paddingLeft: 18,
        paddingRight: duoRightPad,
        paddingBottom: 32,
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: 18,
      }}
    >
      {/* Zero-Dropoff Factory Setup (GitHub -> Convex -> Credits; hidden once all 3 ready) */}
      <FactorySetupCard />

      {/* Serene Studio Heading + Recessed Focal Composer */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2
          style={{
            margin: 0,
            paddingInline: 2,
            fontFamily: 'var(--app-font-display)',
            fontSize: 22,
            fontWeight: 680,
            letterSpacing: '-0.03em',
            lineHeight: 1.2,
            color: 'var(--ds-ink)',
          }}
        >
          What do you want to build?
        </h2>

        <section aria-label="Start building">
          <div
            style={{
              backgroundColor: 'var(--ds-surface)',
              border: '1px solid var(--ds-border-strong)',
              borderRadius: 16,
              padding: '11px 12px 9px',
              boxShadow: '0 6px 20px light-dark(rgba(0,0,0,0.04), rgba(0,0,0,0.28))',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <UI.TextArea
              aria-label="What do you want to build?"
              placeholder="Describe an app, game, or agent…"
              value={draft}
              onValueChange={setDraft}
              style={{
                width: '100%',
                border: 0,
                outline: 'none',
                backgroundColor: 'transparent',
                color: 'var(--ds-ink)',
                fontSize: 15,
                lineHeight: 1.48,
                minHeight: 74,
                maxHeight: 164,
                fontFamily: 'var(--app-font)',
                padding: '4px 6px',
                boxSizing: 'border-box',
              }}
            />

            <DictationStatusBar
              phase={voice.phase}
              transcript={voice.transcript}
              error={voice.error}
              onCancel={voice.cancel}
              onDismiss={voice.dismiss}
            />

            {/* Platform Target Bar (Logos + Labels for Web/iOS/Android/Mac + expandable MCP/API/CLI/SDK/Claude/Codex) */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                paddingTop: 8,
                borderTop: '1px solid var(--ds-border)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <div role="group" aria-label="Target platforms" style={{ minWidth: 0, flex: 1 }}>
                  <UI.Scroll
                    axis="x"
                    showsHorizontalScrollIndicator={false}
                    style={{ width: '100%' }}
                    contentStyle={{
                      display: 'flex',
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 4,
                    }}
                  >
                    {CONSUMER_PLATFORMS.map((p) => {
                      const active = targets.includes(p.key)
                      return (
                        <button
                          key={p.key}
                          type="button"
                          className="ds-btn"
                          aria-pressed={active}
                          aria-label={`${p.label}${p.locked ? ' (included)' : ''}`}
                          onClick={() => toggleTarget(p.key)}
                          style={{
                            height: 28,
                            padding: '0 8px',
                            borderRadius: 8,
                            gap: 5,
                            flexShrink: 0,
                            whiteSpace: 'nowrap',
                            backgroundColor: active ? 'var(--ds-surface-2)' : 'transparent',
                            border: active
                              ? '1px solid var(--ds-border-strong)'
                              : '1px solid var(--ds-border)',
                            color: active ? 'var(--ds-ink)' : 'var(--ds-ink-muted)',
                            fontSize: 11.5,
                            fontWeight: active ? 600 : 500,
                            opacity: active ? 1 : 0.72,
                          }}
                        >
                          <PlatformIcon platform={p.key} size={13} />
                          <span>{p.label}</span>
                        </button>
                      )
                    })}

                    <button
                      type="button"
                      className="ds-btn"
                      aria-expanded={showAgentTargets}
                      aria-label="Toggle MCP, API, CLI, SDK, Claude, and Codex targets"
                      onClick={() => {
                        One.Haptics.selection()
                        setShowAgentTargets((v) => !v)
                      }}
                      style={{
                        height: 28,
                        padding: '0 8px',
                        borderRadius: 8,
                        gap: 4,
                        flexShrink: 0,
                        whiteSpace: 'nowrap',
                        backgroundColor:
                          showAgentTargets || activeAgentCount > 0
                            ? 'var(--ds-surface-2)'
                            : 'transparent',
                        border: '1px solid var(--ds-border)',
                        color: 'var(--ds-ink-secondary)',
                        fontSize: 11.5,
                        fontWeight: 560,
                      }}
                    >
                      <PlatformIcon platform="mcp" size={12.5} />
                      <span>{activeAgentCount > 0 ? `+${activeAgentCount}` : 'More'}</span>
                    </button>
                  </UI.Scroll>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                  <DictationButton
                    phase={voice.phase}
                    size={32}
                    onPress={() => void voice.toggle()}
                  />

                  <button
                    type="button"
                    className="ds-btn"
                    aria-label="Start building in chat"
                    disabled={!canSubmit}
                    onClick={handleSubmit}
                    style={{
                      width: 32,
                      height: 32,
                      minWidth: 32,
                      minHeight: 32,
                      borderRadius: 999,
                      backgroundColor: canSubmit ? 'var(--ds-inverse)' : 'var(--ds-surface-2)',
                      color: canSubmit ? 'var(--ds-inverse-ink)' : 'var(--ds-ink-muted)',
                      opacity: 1,
                      flexShrink: 0,
                    }}
                  >
                    <Glyph name="send" size={14.5} />
                  </button>
                </div>
              </div>

              {showAgentTargets ? (
                <div
                  role="group"
                  aria-label="Agent and developer surfaces"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 4,
                    paddingTop: 2,
                  }}
                >
                  {AGENT_PLATFORMS.map((p) => {
                    const active = targets.includes(p.key)
                    return (
                      <button
                        key={p.key}
                        type="button"
                        className="ds-btn"
                        aria-pressed={active}
                        aria-label={p.label}
                        onClick={() => toggleTarget(p.key)}
                        style={{
                          height: 28,
                          padding: '0 8px',
                          borderRadius: 8,
                          gap: 5,
                          backgroundColor: active ? 'var(--ds-surface-2)' : 'transparent',
                          border: active
                            ? '1px solid var(--ds-border-strong)'
                            : '1px solid var(--ds-border)',
                          color: active ? 'var(--ds-ink)' : 'var(--ds-ink-muted)',
                          fontSize: 11.5,
                          fontWeight: active ? 600 : 500,
                        }}
                      >
                        <PlatformIcon platform={p.key} size={13} />
                        <span>{p.label}</span>
                      </button>
                    )
                  })}
                </div>
              ) : null}
            </div>
          </div>
        </section>
      </div>

      {/* Tactile Monochrome 2x2 Starters (Apps, Games & Agents — Minimalist, Zero Redundant Links) */}
      <section aria-label="Quick start templates">
        <div className="ds-recipe-grid">
          {STARTER_RECIPES.map((recipe) => (
            <button
              key={recipe.id}
              type="button"
              className="ds-btn ds-recipe-card"
              aria-label={`Start with ${recipe.title}`}
              style={{
                backgroundColor: 'var(--ds-surface)',
                border: '1px solid var(--ds-border-strong)',
                borderRadius: 12,
                padding: '11px 12px',
              }}
              onClick={() => {
                One.Haptics.selection()
                setDraft(recipe.prompt)
                setTargets(recipe.targets)
                if (recipe.targets.some((t) => AGENT_PLATFORMS.some((a) => a.key === t))) {
                  setShowAgentTargets(true)
                }
              }}
            >
              <Glyph name={recipe.icon} size={16} color="var(--ds-ink-secondary)" />
              <span
                style={{
                  fontSize: 13.5,
                  fontWeight: 560,
                  letterSpacing: '-0.015em',
                  lineHeight: 1.25,
                  color: 'var(--ds-ink)',
                }}
              >
                {recipe.title}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* Serene Hairline Recent Apps List */}
      {recentApps.length > 0 ? (
        <section
          aria-label="Recent apps"
          style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingInline: 4,
            }}
          >
            <span
              style={{
                fontSize: 11.5,
                fontWeight: 650,
                letterSpacing: '0.04em',
                textTransform: 'uppercase',
                color: 'var(--ds-ink-muted)',
              }}
            >
              Apps
            </span>
            <button
              type="button"
              className="ds-btn ds-ghost-icon"
              aria-label="See all apps"
              onClick={() => {
                One.Haptics.selection()
                setActiveTab('apps')
              }}
              style={{ width: 28, height: 28, minWidth: 28, minHeight: 28 }}
            >
              <Glyph name="chevron-right" size={14} />
            </button>
          </div>

          <div className="ds-row-list">
            {recentApps.map((app) => {
              const health = appHealth(app.deployments)
              return (
                <button
                  key={app._id}
                  type="button"
                  className="ds-btn ds-app-row"
                  aria-label={`Open ${app.name}`}
                  onClick={() => {
                    One.Haptics.selection()
                    selectApp(app.slug, true)
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
                    <AppGlyphTile name={app.name} slug={app.slug} size={34} />
                    <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                      <span
                        style={{
                          fontSize: 14,
                          fontWeight: 620,
                          letterSpacing: '-0.01em',
                          color: 'var(--ds-ink)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {app.name}
                      </span>
                      <span style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}>
                        {formatRelativeTime(app.lastActivityAt)}
                      </span>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                    {health === 'building' ? <DisposablInlineLoader /> : null}
                    {health === 'error' ? (
                      <Glyph name="alert" size={14} color="var(--ds-error)" />
                    ) : null}
                    <Glyph name="chevron-right" size={14} color="var(--ds-ink-muted)" />
                  </div>
                </button>
              )
            })}
          </div>
        </section>
      ) : null}
    </main>
  )
}
