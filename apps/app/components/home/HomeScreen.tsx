import { platform, useSafeAreaInsets } from 'one'
import { Popover, TextArea } from 'one/ui'
import { useState } from 'react'
import {
  pickPendingAttachments,
  uploadPendingAttachments,
  type PendingAttachment,
} from '../../lib/attachments'
import { hapticImpact, hapticSelection } from '../../lib/native'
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
  icon: GlyphName
  targets: PlatformKey[]
  prompt: string
}> = [
  {
    id: 'secret-santa',
    title: 'Secret Santa',
    icon: 'gift',
    targets: ['web', 'ios', 'android'],
    prompt:
      'Build a Secret Santa holiday exchange app where friends join via link, add wishlists, set budgets, and draw matches secretly.',
  },
  {
    id: 'neon-drift',
    title: 'Holiday Arcade',
    icon: 'flame',
    targets: ['web', 'ios', 'android'],
    prompt:
      'Build a smooth 60 FPS snowy downhill arcade game with touch controls, ghost replays, and a family leaderboard.',
  },
  {
    id: 'holiday-menu',
    title: 'Holiday Menu',
    icon: 'meal',
    targets: ['web', 'ios', 'android'],
    prompt:
      'Build a calm Christmas dinner planner where family members claim dishes, share recipes, and track oven prep timers with a smart grocery list.',
  },
  {
    id: 'inbox-agent',
    title: 'Expense Agent',
    icon: 'terminal',
    targets: ['web', 'mcp', 'claude-plugin'],
    prompt:
      'Build a shared trip & receipt expense agent with a clean web dashboard, MCP server, and Claude plugin that logs and splits bills automatically.',
  },
]

const CONSUMER_PLATFORMS: ReadonlyArray<{ key: PlatformKey; label: string }> = [
  { key: 'web', label: 'Web' },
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
  const {
    apps,
    generateUploadUrl,
    launchPromptInChat,
    selectApp,
    sendChatMessage,
    setActiveTab,
    showToast,
  } = useWorkspace()
  const [draft, setDraft] = useState('')
  const [targets, setTargets] = useState<PlatformKey[]>(['web', 'ios', 'android'])
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pendingFiles, setPendingFiles] = useState<PendingAttachment[]>([])
  const [sending, setSending] = useState(false)
  const voice = useDictation(setDraft)
  const insets =
    typeof useSafeAreaInsets === 'function'
      ? useSafeAreaInsets()
      : { top: 0, right: 0, bottom: 0, left: 0 }
  const duoRightPad =
    platform === 'ios' && insets.right >= 12 ? Math.max(60, insets.right + 44) : undefined

  const toggleTarget = (key: PlatformKey) => {
    hapticSelection()
    setTargets((prev) =>
      prev.includes(key)
        ? prev.length > 1
          ? prev.filter((p) => p !== key)
          : prev
        : [...prev, key],
    )
  }

  const handlePickFiles = async () => {
    hapticSelection()
    try {
      const next = await pickPendingAttachments(pendingFiles.length, 5)
      if (next.length) setPendingFiles((prev) => [...prev, ...next].slice(0, 5))
    } catch {
      showToast('File picker unavailable', 'error')
    }
  }

  const handleSubmit = async () => {
    if (sending) return
    const clean = joinSpeech(draft, voice.flush()).trim()
    if (!clean && !pendingFiles.length) return
    hapticImpact('medium')
    const suffix =
      targets.length > 1
        ? ` (target platforms: ${targets.map((p) => (p === 'ios' ? 'iOS & iPhone Duo' : p)).join(', ')})`
        : ''
    const promptText = clean ? `${clean}${suffix}` : ''

    if (!pendingFiles.length) {
      setDraft('')
      setPickerOpen(false)
      launchPromptInChat(promptText, { autoSend: true })
      return
    }

    const filesToSend = pendingFiles
    setSending(true)
    setDraft('')
    setPendingFiles([])
    setPickerOpen(false)
    try {
      const uploaded = await uploadPendingAttachments(filesToSend, generateUploadUrl)
      setActiveTab('chat')
      const result = await sendChatMessage(promptText, uploaded)
      if (result?.steered) showToast('Queued — steering active build')
    } catch {
      setDraft(clean)
      setPendingFiles(filesToSend)
      showToast('Could not upload attachments', 'error')
    } finally {
      setSending(false)
    }
  }

  const canSubmit =
    !sending && Boolean(draft.trim() || voice.transcript.trim() || pendingFiles.length)
  const recentApps = apps.slice(0, 5)
  const visibleIcons = targets.slice(0, 4)
  const extraCount = Math.max(0, targets.length - visibleIcons.length)

  return (
    <main
      className="ds-scroll-pad ds-home-page"
      style={duoRightPad ? { paddingRight: duoRightPad } : undefined}
    >
      <FactorySetupCard />

      <div className="ds-col" style={{ gap: 12 }}>
        <h2 className="ds-home-h2">What do you want to build?</h2>

        <section aria-label="Start building">
          <div className="ds-home-composer">
            {pendingFiles.length > 0 ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {pendingFiles.map((att) => (
                  <div
                    key={att.id}
                    className={`ds-chat-pending-item${att.kind === 'image' ? ' is-img' : ''}`}
                  >
                    {att.kind === 'image' ? (
                      <img src={att.uri} alt={att.filename} className="ds-chat-pending-img" />
                    ) : (
                      <>
                        <Glyph name="attach" size={13} />
                        <span className="ds-truncate" style={{ fontSize: 12, maxWidth: 130 }}>
                          {att.filename}
                        </span>
                      </>
                    )}
                    <button
                      type="button"
                      className={`ds-btn ds-chat-pending-rm${att.kind === 'image' ? ' is-img' : ''}`}
                      aria-label={`Remove ${att.filename}`}
                      onClick={() => setPendingFiles((p) => p.filter((x) => x.id !== att.id))}
                    >
                      <Glyph name="close" size={11} />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            <TextArea
              aria-label="What do you want to build?"
              placeholder="Describe an app, game, or agent…"
              value={draft}
              onValueChange={setDraft}
              className="ds-home-textarea"
            />
            <DictationStatusBar
              phase={voice.phase}
              transcript={voice.transcript}
              error={voice.error}
              onCancel={voice.cancel}
              onDismiss={voice.dismiss}
            />

            {/* Attach + Subtle Icon-Only Multi-Select Platform Dropdown + Voice & Send */}
            <div className="ds-home-target-bar">
              <div className="ds-row-between" style={{ gap: 8 }}>
                <div className="ds-row" style={{ gap: 7 }}>
                  <button
                    type="button"
                    className="ds-btn ds-home-attach-btn"
                    aria-label="Attach files"
                    disabled={sending}
                    onClick={() => void handlePickFiles()}
                  >
                    <span className="ds-badge-host">
                      <Glyph name="plus" size={17} />
                      {pendingFiles.length > 0 ? (
                        <span
                          className="ds-super-badge"
                          style={{
                            backgroundColor: 'var(--ds-inverse)',
                            color: 'var(--ds-inverse-ink)',
                          }}
                        >
                          {pendingFiles.length}
                        </span>
                      ) : null}
                    </span>
                  </button>

                  <Popover.Root
                    open={pickerOpen}
                    onOpenChange={(next) => {
                      if (next) hapticSelection()
                      setPickerOpen(next)
                    }}
                  >
                    <Popover.Trigger
                      className="ds-btn"
                      aria-label="Select target platforms"
                      aria-expanded={pickerOpen}
                      onClick={() => {
                        hapticSelection()
                        setPickerOpen((v) => !v)
                      }}
                      style={{
                        height: 34,
                        padding: '0 10px',
                        borderRadius: 999,
                        gap: 7,
                        backgroundColor: pickerOpen ? 'var(--ds-surface-2)' : 'transparent',
                        border: '1px solid var(--ds-border)',
                        color: 'var(--ds-ink-secondary)',
                      }}
                    >
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          color: 'var(--ds-ink)',
                        }}
                      >
                        {visibleIcons.map((key) => (
                          <PlatformIcon key={key} platform={key} size={14} />
                        ))}
                      </span>
                      {extraCount > 0 ? (
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            color: 'var(--ds-ink-muted)',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          +{extraCount}
                        </span>
                      ) : null}
                      <span
                        style={{
                          display: 'inline-flex',
                          transform: pickerOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                          transition: 'transform 140ms ease',
                        }}
                      >
                        <Glyph name="chevron-down" size={11.5} color="var(--ds-ink-muted)" />
                      </span>
                    </Popover.Trigger>

                    {pickerOpen ? (
                      <Popover.Viewport>
                        <Popover.Popup
                          side="bottom"
                          align="start"
                          sideOffset={8}
                          style={{
                            width: 248,
                            maxWidth: 'calc(100vw - 36px)',
                            padding: 8,
                            borderRadius: 14,
                            backgroundColor: 'var(--ds-elevated)',
                            border: '1px solid var(--ds-border-strong)',
                            boxShadow: '0 16px 40px light-dark(rgba(0,0,0,0.14), rgba(0,0,0,0.82))',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                            zIndex: 75,
                          }}
                        >
                          <div
                            role="group"
                            aria-label="Target platforms"
                            style={{ display: 'flex', flexDirection: 'column', gap: 2 }}
                          >
                            <span
                              style={{
                                fontSize: 10.5,
                                fontWeight: 650,
                                letterSpacing: '0.04em',
                                textTransform: 'uppercase',
                                color: 'var(--ds-ink-muted)',
                                padding: '4px 8px 2px',
                              }}
                            >
                              Apps
                            </span>
                            {CONSUMER_PLATFORMS.map((p) => {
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
                                    width: '100%',
                                    justifyContent: 'space-between',
                                    minHeight: 34,
                                    padding: '0 8px',
                                    borderRadius: 9,
                                    backgroundColor: active ? 'var(--ds-selected)' : 'transparent',
                                    color: active ? 'var(--ds-ink)' : 'var(--ds-ink-secondary)',
                                    fontSize: 13,
                                    fontWeight: active ? 600 : 500,
                                  }}
                                >
                                  <span
                                    style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}
                                  >
                                    <PlatformIcon platform={p.key} size={14.5} />
                                    <span>{p.label}</span>
                                  </span>
                                  {active ? (
                                    <Glyph name="check" size={13.5} color="var(--ds-ink)" />
                                  ) : null}
                                </button>
                              )
                            })}

                            <span
                              style={{
                                height: 1,
                                backgroundColor: 'var(--ds-border)',
                                margin: '4px 6px',
                              }}
                              aria-hidden="true"
                            />

                            <span
                              style={{
                                fontSize: 10.5,
                                fontWeight: 650,
                                letterSpacing: '0.04em',
                                textTransform: 'uppercase',
                                color: 'var(--ds-ink-muted)',
                                padding: '2px 8px 2px',
                              }}
                            >
                              Agents &amp; APIs
                            </span>
                            <div
                              style={{
                                display: 'grid',
                                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                                gap: 2,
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
                                      width: '100%',
                                      justifyContent: 'space-between',
                                      minHeight: 32,
                                      padding: '0 8px',
                                      borderRadius: 8,
                                      backgroundColor: active
                                        ? 'var(--ds-selected)'
                                        : 'transparent',
                                      color: active ? 'var(--ds-ink)' : 'var(--ds-ink-secondary)',
                                      fontSize: 12.5,
                                      fontWeight: active ? 600 : 500,
                                    }}
                                  >
                                    <span
                                      style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 7,
                                      }}
                                    >
                                      <PlatformIcon platform={p.key} size={13.5} />
                                      <span>{p.label}</span>
                                    </span>
                                    {active ? (
                                      <Glyph name="check" size={12} color="var(--ds-ink)" />
                                    ) : null}
                                  </button>
                                )
                              })}
                            </div>
                          </div>
                        </Popover.Popup>
                      </Popover.Viewport>
                    ) : null}
                  </Popover.Root>
                </div>

                <div className="ds-row" style={{ gap: 6, flexShrink: 0 }}>
                  <DictationButton
                    phase={voice.phase}
                    disabled={sending}
                    size={34}
                    onPress={() => void voice.toggle()}
                  />
                  <button
                    type="button"
                    className={`ds-btn ds-home-send${canSubmit ? ' is-ready' : ''}`}
                    aria-label="Start building in chat"
                    disabled={!canSubmit}
                    onClick={() => void handleSubmit()}
                  >
                    {sending ? <DisposablInlineLoader /> : <Glyph name="send" size={15.5} />}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      <section aria-label="Quick start templates">
        <div className="ds-recipe-grid">
          {STARTER_RECIPES.map((recipe) => (
            <button
              key={recipe.id}
              type="button"
              className="ds-btn ds-recipe-card"
              aria-label={`Start with ${recipe.title}`}
              style={{ padding: '11px 12px' }}
              onClick={() => {
                hapticSelection()
                setDraft(recipe.prompt)
                setTargets(recipe.targets)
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

      {recentApps.length > 0 ? (
        <section aria-label="Recent apps" className="ds-col" style={{ gap: 6 }}>
          <div className="ds-row-between" style={{ paddingInline: 4 }}>
            <span className="ds-eyebrow">Apps</span>
            <button
              type="button"
              className="ds-btn ds-ghost-icon"
              aria-label="See all apps"
              onClick={() => {
                hapticSelection()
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
                    hapticSelection()
                    selectApp(app.slug, true)
                  }}
                >
                  <div className="ds-row" style={{ gap: 11, minWidth: 0 }}>
                    <AppGlyphTile name={app.name} slug={app.slug} size={34} />
                    <div className="ds-col" style={{ minWidth: 0, gap: 1 }}>
                      <span
                        className="ds-truncate"
                        style={{
                          fontSize: 14,
                          fontWeight: 620,
                          letterSpacing: '-0.01em',
                          color: 'var(--ds-ink)',
                        }}
                      >
                        {app.name}
                      </span>
                      <span style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}>
                        {formatRelativeTime(app.lastActivityAt)}
                      </span>
                    </div>
                  </div>
                  <div className="ds-row" style={{ flexShrink: 0 }}>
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
