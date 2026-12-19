import { platform, useWindowSize } from 'one'
import { SafeArea, Scroll, Sheet, TextArea } from 'one/ui'
import { useEffect, useState } from 'react'
import {
  pickPendingAttachments,
  uploadPendingAttachments,
  type PendingAttachment,
} from '../../lib/attachments'
import { hapticImpact, hapticSelection } from '../../lib/native'
import type { PlatformKey } from '../../lib/types'
import { joinSpeech, useDictation } from '../../lib/useDictation'
import { DictationButton } from '../chat/DictationControls'
import { DisposablInlineLoader } from '../design/Brand'
import { Glyph, PlatformIcon, type GlyphName } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'

const CORE_PLATFORMS: ReadonlyArray<{ key: PlatformKey; label: string }> = [
  { key: 'web', label: 'Web' },
  { key: 'ios', label: 'iOS' },
  { key: 'android', label: 'Android' },
  { key: 'macos', label: 'Mac' },
]

const EXTRA_PLATFORMS: ReadonlyArray<{ key: PlatformKey; label: string }> = [
  { key: 'mcp', label: 'MCP' },
  { key: 'api', label: 'API' },
  { key: 'cli', label: 'CLI' },
  { key: 'sdk', label: 'SDK' },
  { key: 'claude-plugin', label: 'Claude' },
  { key: 'codex-plugin', label: 'Codex' },
]

const PLATFORM_NAMES: Record<PlatformKey, string> = {
  web: 'Web',
  ios: 'iOS',
  android: 'Android',
  macos: 'Mac',
  mcp: 'MCP',
  api: 'API',
  cli: 'CLI',
  sdk: 'SDK',
  'claude-plugin': 'Claude',
  'codex-plugin': 'Codex',
}

const QUICK_IDEAS: ReadonlyArray<{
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
    id: 'holiday-arcade',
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
    id: 'expense-agent',
    title: 'Expense Agent',
    icon: 'terminal',
    targets: ['web', 'mcp', 'claude-plugin'],
    prompt:
      'Build a shared trip & receipt expense agent with a clean web dashboard, MCP server, and Claude plugin that logs and splits bills automatically.',
  },
]

export function NewAppSheet() {
  const {
    newAppSheetOpen,
    setNewAppSheetOpen,
    setActiveTab,
    sendChatMessage,
    generateUploadUrl,
    showToast,
  } = useWorkspace()
  const { height: winHeight } = useWindowSize()
  const [prompt, setPrompt] = useState('')
  const [targets, setTargets] = useState<PlatformKey[]>(['web', 'ios', 'android'])
  const [showMorePlatforms, setShowMorePlatforms] = useState(false)
  const [pendingFiles, setPendingFiles] = useState<PendingAttachment[]>([])
  const [sending, setSending] = useState(false)
  const voice = useDictation(setPrompt)

  useEffect(() => {
    if (voice.error) {
      showToast(voice.error, 'error')
      voice.dismiss()
    }
  }, [voice.error, voice.dismiss, showToast])

  if (!newAppSheetOpen) return null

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

  const handleCreate = async () => {
    if (sending) return
    const clean = joinSpeech(prompt, voice.flush()).trim()
    if (!clean && !pendingFiles.length) return
    setSending(true)
    hapticImpact('medium')

    const platformList = targets.map((p) => PLATFORM_NAMES[p]).join(', ')
    const fullMessage = clean
      ? `${clean}\n\nPlatforms: ${platformList}`
      : `Platforms: ${platformList}`
    const filesToSend = pendingFiles

    try {
      const uploaded =
        filesToSend.length > 0 ? await uploadPendingAttachments(filesToSend, generateUploadUrl) : []
      setPrompt('')
      setPendingFiles([])
      setNewAppSheetOpen(false)
      setActiveTab('chat')
      const result = await sendChatMessage(fullMessage, uploaded)
      if (result?.steered) showToast('Queued — steering active build')
    } catch {
      showToast('Could not start build', 'error')
    } finally {
      setSending(false)
    }
  }

  const livePrompt = voice.phase === 'listening' ? joinSpeech(prompt, voice.transcript) : prompt
  const canSubmit = !sending && Boolean(livePrompt.trim() || pendingFiles.length)

  return (
    <Sheet.Root open onOpenChange={setNewAppSheetOpen} snapPoints={[0.9]}>
      <Sheet.Viewport>
        <Sheet.Backdrop className="ds-sheet-backdrop" />
        <Sheet.Popup
          aria-label="New app"
          className="ds-sheet-popup"
          style={
            platform === 'ios' && winHeight > 0
              ? { minHeight: Math.round(winHeight * 0.9) }
              : undefined
          }
        >
          <SafeArea.View
            edges={['left', 'right', 'bottom']}
            style={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            <header className="ds-sheet-header">
              <Sheet.Close className="ds-btn ds-sheet-close" aria-label="Close">
                <Glyph name="close" size={18} />
              </Sheet.Close>
              <strong className="ds-sheet-title">New App</strong>
              <span style={{ width: 38 }} aria-hidden="true" />
            </header>

            <Scroll style={{ flex: 1, minHeight: 0 }} keyboardDismissMode="interactive">
              <div className="ds-new-app-body">
                {/* Clean, borderless 5-line prompt box (no lines, no blue focus) */}
                <div className="ds-new-app-composer">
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
                              <span className="ds-truncate" style={{ fontSize: 12, maxWidth: 120 }}>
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
                    aria-label="Describe your app"
                    placeholder={
                      voice.phase === 'listening'
                        ? 'Listening…'
                        : 'Describe what you want to build…'
                    }
                    value={livePrompt}
                    onValueChange={setPrompt}
                    className="ds-new-app-textarea"
                  />

                  <div className="ds-row-between">
                    <button
                      type="button"
                      className="ds-btn ds-chat-attach-btn"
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

                    <div className="ds-row" style={{ gap: 6 }}>
                      <DictationButton
                        phase={voice.phase}
                        disabled={sending}
                        size={34}
                        onPress={() => void voice.toggle()}
                      />
                      <button
                        type="button"
                        className={`ds-btn ds-chat-send-btn${canSubmit ? ' is-ready' : ''}`}
                        aria-label="Send prompt"
                        disabled={!canSubmit}
                        onClick={() => void handleCreate()}
                      >
                        {sending ? <DisposablInlineLoader /> : <Glyph name="send" size={15} />}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Simple 1-tap starter ideas */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
                  {QUICK_IDEAS.map((idea) => (
                    <button
                      key={idea.id}
                      type="button"
                      className="ds-btn ds-secondary-pill ds-pill-sm"
                      onClick={() => {
                        hapticSelection()
                        setPrompt(idea.prompt)
                        setTargets(idea.targets)
                      }}
                    >
                      <Glyph name={idea.icon} size={13} />
                      <span>{idea.title}</span>
                    </button>
                  ))}
                </div>

                {/* Simple, clean pill platform selector */}
                <div className="ds-col" style={{ gap: 10 }}>
                  <div className="ds-row-between">
                    <span className="ds-eyebrow">Platforms</span>
                    <button
                      type="button"
                      className="ds-btn"
                      aria-expanded={showMorePlatforms}
                      onClick={() => {
                        hapticSelection()
                        setShowMorePlatforms((v) => !v)
                      }}
                      style={{
                        fontSize: 12,
                        fontWeight: 560,
                        color: 'var(--ds-ink-muted)',
                        minHeight: 26,
                        padding: '0 6px',
                      }}
                    >
                      <span>{showMorePlatforms ? 'Less' : 'More'}</span>
                    </button>
                  </div>

                  <div className="ds-new-app-pills" role="group" aria-label="Target platforms">
                    {CORE_PLATFORMS.map((p) => {
                      const active = targets.includes(p.key)
                      return (
                        <button
                          key={p.key}
                          type="button"
                          className={`ds-btn ds-plat-pill${active ? ' is-selected' : ''}`}
                          aria-pressed={active}
                          aria-label={p.label}
                          onClick={() => toggleTarget(p.key)}
                        >
                          <PlatformIcon platform={p.key} size={14} />
                          <span>{p.label}</span>
                        </button>
                      )
                    })}

                    {showMorePlatforms
                      ? EXTRA_PLATFORMS.map((p) => {
                          const active = targets.includes(p.key)
                          return (
                            <button
                              key={p.key}
                              type="button"
                              className={`ds-btn ds-plat-pill${active ? ' is-selected' : ''}`}
                              aria-pressed={active}
                              aria-label={p.label}
                              onClick={() => toggleTarget(p.key)}
                            >
                              <PlatformIcon platform={p.key} size={13.5} />
                              <span>{p.label}</span>
                            </button>
                          )
                        })
                      : null}
                  </div>
                </div>
              </div>
            </Scroll>

            <div className="ds-sheet-footer">
              <button
                type="button"
                className="ds-btn ds-primary-pill ds-sheet-cta"
                disabled={!canSubmit}
                onClick={() => void handleCreate()}
              >
                {sending ? (
                  <DisposablInlineLoader />
                ) : (
                  <>
                    <span>Start building</span>
                    <Glyph name="send" size={15} />
                  </>
                )}
              </button>
            </div>
          </SafeArea.View>
        </Sheet.Popup>
      </Sheet.Viewport>
    </Sheet.Root>
  )
}
