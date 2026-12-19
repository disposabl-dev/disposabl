import { One, platform, useKeyboardValues, type VirtualListHandle } from 'one'
import { Scroll, TextArea, VirtualList } from 'one/ui'
import { Values } from 'one/values'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  pickPendingAttachments,
  uploadPendingAttachments,
  type PendingAttachment,
} from '../../lib/attachments'
import { copyText, hapticImpact, hapticSelection } from '../../lib/native'
import {
  formatDuration,
  type AppItem,
  type ChatMessageItem,
  type PlatformKey,
} from '../../lib/types'
import { joinSpeech, useDictation } from '../../lib/useDictation'
import {
  AppGlyphTile,
  DisposablInlineLoader,
  DisposablLoader,
  DisposablMark,
} from '../design/Brand'
import { Glyph, PlatformIcon, type GlyphName } from '../design/Icons'
import { useChatDraft, useChatMessages, useWorkspace } from '../shell/WorkspaceContext'
import { ChatBillingCard, ChatConnectionsCard, parseChatGate } from './ChatOnboardingCards'
import { DictationButton } from './DictationControls'
import { MessageMarkdown } from './MessageMarkdown'

const CONSUMER_KEYS: readonly PlatformKey[] = ['web', 'ios', 'android', 'macos']

const STARTER_RECIPES: ReadonlyArray<{
  id: string
  title: string
  icon: GlyphName
  prompt: string
}> = [
  {
    id: 'secret-santa',
    title: 'Secret Santa',
    icon: 'gift',
    prompt:
      'Build a Secret Santa holiday exchange app where friends join via link, add wishlists, set budgets, and draw matches secretly.',
  },
  {
    id: 'holiday-arcade',
    title: 'Holiday Arcade',
    icon: 'flame',
    prompt:
      'Build a smooth 60 FPS snowy downhill arcade game with touch controls, ghost replays, and a family leaderboard.',
  },
  {
    id: 'holiday-menu',
    title: 'Holiday Menu',
    icon: 'meal',
    prompt:
      'Build a calm Christmas dinner planner where family members claim dishes, share recipes, and track oven prep timers with a smart grocery list.',
  },
  {
    id: 'expense-agent',
    title: 'Expense Agent',
    icon: 'terminal',
    prompt:
      'Build a shared trip & receipt expense agent with a clean web dashboard, MCP server, and Claude plugin that logs and splits bills automatically.',
  },
]

function matchMentionedApp(text: string, apps: AppItem[]): AppItem | null {
  const lower = text.toLowerCase()
  return (
    apps.find(
      (a) => lower.includes(a.name.toLowerCase()) || lower.includes(a.slug.toLowerCase()),
    ) ?? null
  )
}

function ActiveBuildPill({ onStop }: { onStop?: () => void }) {
  const [tickSec, setTickSec] = useState(1)
  useEffect(() => {
    setTickSec(1)
    const timer = setInterval(() => setTickSec((s) => s + 1), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <div role="status" className="ds-chat-working">
      <span className="ds-chat-working-line" aria-hidden="true" />
      <span className="ds-chat-working-pill">
        <DisposablInlineLoader />
        <span>Working · {formatDuration(tickSec)}</span>
        {onStop ? (
          <button
            type="button"
            className="ds-btn ds-chat-stop-btn"
            aria-label="Stop building"
            onClick={onStop}
          >
            <Glyph name="stop" size={9.5} />
          </button>
        ) : null}
      </span>
      <span className="ds-chat-working-line" aria-hidden="true" />
    </div>
  )
}

function ToolStepsDisclosure({ steps }: { steps: ChatMessageItem['toolSteps'] }) {
  const [open, setOpen] = useState(false)
  if (!steps.length) return null
  const hasError = steps.some((s) => s.exitCode !== undefined && s.exitCode !== 0)
  const isRunning = steps.some(
    (s) => s.state === 'input-streaming' || s.state === 'input-available',
  )
  const label = `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`

  return (
    <div>
      <button
        type="button"
        className="ds-btn ds-chat-steps-btn"
        aria-label={`Toggle ${label}`}
        aria-expanded={open}
        onClick={() => {
          hapticSelection()
          setOpen((v) => !v)
        }}
      >
        {isRunning ? (
          <DisposablInlineLoader />
        ) : hasError ? (
          <Glyph name="alert" size={12} color="var(--ds-error)" />
        ) : (
          <Glyph name="check" size={12} color="var(--ds-ink-muted)" />
        )}
        <span>{label}</span>
        <Glyph
          name={open ? 'chevron-down' : 'chevron-right'}
          size={11.5}
          color="var(--ds-ink-muted)"
        />
      </button>
      {open ? (
        <div className="ds-chat-steps-box">
          {steps.map((step, i) => (
            <div key={i} className="ds-chat-step-row">
              <span
                className={`ds-chat-step-dot${step.exitCode && step.exitCode !== 0 ? ' is-error' : ''}`}
              />
              <span className="ds-truncate">{step.command || step.name}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function FirstScreenHero({ onSelectRecipe }: { onSelectRecipe: (prompt: string) => void }) {
  return (
    <Scroll
      style={{ flex: 1, minHeight: 0, width: '100%' }}
      contentStyle={{
        flexGrow: 1,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center',
        padding: '24px 18px 16px',
        boxSizing: 'border-box',
      }}
    >
      <div className="ds-chat-hero">
        <DisposablMark size={44} />
        <div className="ds-col" style={{ gap: 6, alignItems: 'center', textAlign: 'center' }}>
          <h2 className="ds-chat-hero-title">What do you want to build?</h2>
          <p className="ds-chat-hero-sub">
            Describe an app, game, or agent — Disposabl builds and ships it across every screen.
          </p>
        </div>

        <section aria-label="Quick start templates" style={{ width: '100%' }}>
          <div className="ds-recipe-grid">
            {STARTER_RECIPES.map((recipe) => (
              <button
                key={recipe.id}
                type="button"
                className="ds-btn ds-recipe-card"
                aria-label={`Start with ${recipe.title}`}
                onClick={() => {
                  hapticSelection()
                  onSelectRecipe(recipe.prompt)
                }}
              >
                <Glyph name={recipe.icon} size={16} color="var(--ds-ink-secondary)" />
                <span
                  style={{
                    fontSize: 13.5,
                    fontWeight: 580,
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
      </div>
    </Scroll>
  )
}

function ChatComposer({
  compact,
  isFirstScreen,
  showScrollBottom,
  onScrollBottom,
  onFocusInput,
}: {
  compact: boolean
  isFirstScreen: boolean
  showScrollBottom: boolean
  onScrollBottom: () => void
  onFocusInput?: () => void
}) {
  const { chatActive, sendChatMessage, stopChatMessage, generateUploadUrl, showToast } =
    useWorkspace()
  const { chatDraft, setChatDraft } = useChatDraft()
  const [pendingFiles, setPendingFiles] = useState<PendingAttachment[]>([])
  const [sending, setSending] = useState(false)
  const [focused, setFocused] = useState(false)
  const voice = useDictation(setChatDraft)

  useEffect(() => {
    if (voice.error) {
      showToast(voice.error, 'error')
      voice.dismiss()
    }
  }, [voice.error, voice.dismiss, showToast])

  const handlePickFiles = async () => {
    hapticSelection()
    try {
      const next = await pickPendingAttachments(pendingFiles.length, 5)
      if (next.length) setPendingFiles((prev) => [...prev, ...next].slice(0, 5))
    } catch {
      showToast('File picker unavailable', 'error')
    }
  }

  const handleSend = async () => {
    if (sending) return
    const text = joinSpeech(chatDraft, voice.flush()).trim()
    if (!text && !pendingFiles.length) return
    setSending(true)
    const filesToSend = pendingFiles
    setChatDraft('')
    setPendingFiles([])
    setFocused(false)
    try {
      One.Keyboard.dismiss()
    } catch {}
    hapticImpact('medium')
    try {
      const uploaded = await uploadPendingAttachments(filesToSend, generateUploadUrl)
      const result = await sendChatMessage(text, uploaded)
      if (result?.steered) showToast('Queued — steering active build')
    } catch {
      setChatDraft(text)
      setPendingFiles(filesToSend)
      showToast('Could not send message', 'error')
    } finally {
      setSending(false)
    }
  }

  const { height: keyboardHeight } = useKeyboardValues()
  const composerMotion = useMemo(
    () =>
      platform === 'ios'
        ? {
            translateY: Values.multiply(Values.max(0, Values.subtract(keyboardHeight, 96)), -1),
          }
        : undefined,
    [keyboardHeight],
  )
  const liveDraft =
    voice.phase === 'listening' ? joinSpeech(chatDraft, voice.transcript) : chatDraft
  const hasContent = Boolean(liveDraft.trim() || pendingFiles.length)
  const expanded = focused || hasContent || voice.active || pendingFiles.length > 0
  const showSendBtn = !chatActive || hasContent || sending
  const outerClass = compact
    ? 'ds-chat-composer-outer is-compact'
    : `ds-chat-composer-outer ds-chat-composer-wrap${platform === 'ios' ? ' is-ios-lift' : ''}`

  return (
    <div className={outerClass} style={{ position: 'relative' }} motion={composerMotion}>
      {showScrollBottom ? (
        <div className="ds-chat-scroll-bottom-wrap">
          <button
            type="button"
            className="ds-btn ds-chat-scroll-bottom"
            aria-label="Scroll to bottom"
            onClick={() => {
              hapticSelection()
              onScrollBottom()
            }}
          >
            <Glyph name="arrow-down" size={16} />
          </button>
        </div>
      ) : null}

      <div className={`ds-chat-composer-card${expanded ? ' is-expanded' : ''}`}>
        {pendingFiles.length > 0 ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, padding: '2px 4px 0' }}>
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

        <div className={`ds-chat-composer-inner${expanded ? ' is-expanded' : ''}`}>
          <button
            type="button"
            className="ds-btn ds-chat-attach-btn ds-cc-attach"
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

          <TextArea
            aria-label="Chat message"
            rows={expanded ? 3 : 1}
            placeholder={
              voice.phase === 'listening'
                ? 'Listening…'
                : chatActive
                  ? 'Steer build or add instructions…'
                  : isFirstScreen
                    ? 'Describe an app, game, or agent…'
                    : 'Message Disposabl…'
            }
            value={liveDraft}
            onValueChange={setChatDraft}
            onFocus={() => {
              setFocused(true)
              onFocusInput?.()
            }}
            onBlur={() => setFocused(false)}
            className={`ds-chat-textarea ds-cc-input${expanded ? ' is-expanded' : ''}`}
          />

          <div className="ds-cc-trailing">
            <DictationButton
              phase={voice.phase}
              disabled={sending}
              size={34}
              onPress={() => void voice.toggle()}
            />

            {chatActive ? (
              <button
                type="button"
                className="ds-btn ds-chat-send-btn is-stop"
                aria-label="Stop response"
                onClick={() => {
                  hapticSelection()
                  void stopChatMessage()
                }}
              >
                <Glyph name="stop" size={13} />
              </button>
            ) : null}

            {showSendBtn ? (
              <button
                type="button"
                className={`ds-btn ds-chat-send-btn${hasContent ? ' is-ready' : ''}`}
                aria-label="Send message"
                disabled={sending || !hasContent}
                onClick={() => void handleSend()}
              >
                {sending ? <DisposablInlineLoader /> : <Glyph name="send" size={15.5} />}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
}

export function ChatScreen({ compact = false }: { compact?: boolean; onOpenSplit?: () => void }) {
  const {
    messages,
    hasMoreMessages,
    remainingEarlierCount,
    loadingEarlier,
    loadEarlierMessages,
    chatLoading,
  } = useChatMessages()
  const {
    chatActive,
    sendChatMessage,
    stopChatMessage,
    reportContent,
    apps,
    selectApp,
    showToast,
  } = useWorkspace()
  const { setChatDraft } = useChatDraft()
  const listRef = useRef<VirtualListHandle>(null)
  const [showScrollBottom, setShowScrollBottom] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [reportedId, setReportedId] = useState<string | null>(null)

  const handleCopy = useCallback(
    async (id: string, text: string) => {
      try {
        await copyText(text)
        hapticSelection()
        setCopiedId(id)
        showToast('Copied', 'success')
        setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 1600)
      } catch {
        showToast('Could not copy', 'error')
      }
    },
    [showToast],
  )

  const handleReport = useCallback(
    async (id: string, text: string) => {
      try {
        hapticSelection()
        await reportContent(id, text)
        setReportedId(id)
        showToast('Response reported for review', 'success')
      } catch {
        showToast('Could not submit report', 'error')
      }
    },
    [reportContent, showToast],
  )

  const lastUserMessageText = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (m?.role === 'user' && m.text.trim()) return m.text.trim()
    }
    return null
  }, [messages])

  const handleContinueAfterGate = useCallback(() => {
    if (chatActive) return
    const resumeText = lastUserMessageText
      ? `Continue building: ${lastUserMessageText}`
      : 'Continue building'
    void sendChatMessage(resumeText)
  }, [chatActive, lastUserMessageText, sendChatMessage])

  const hasWorkingAssistant = useMemo(
    () => messages.some((m) => m.role === 'assistant' && m.working),
    [messages],
  )

  const lastMessageId = messages[messages.length - 1]?.id ?? null

  const renderMessage = useCallback(
    (msg: ChatMessageItem) => {
      const wrapClass = `ds-chat-msg-wrap${compact ? ' is-compact' : ''}`
      if (msg.role === 'user') {
        return (
          <div className={wrapClass}>
            <article className={`ds-chat-user${compact ? ' is-compact' : ''}`}>
              {msg.attachments.length > 0 ? (
                <div className="ds-chat-att-row">
                  {msg.attachments.map((att, aIdx) =>
                    att.kind === 'image' && att.url ? (
                      <img
                        key={aIdx}
                        src={att.url}
                        alt={att.filename}
                        style={{
                          width: msg.attachments.length === 1 ? 200 : 96,
                          height: msg.attachments.length === 1 ? 140 : 96,
                          objectFit: 'cover',
                          borderRadius: 16,
                          border: '1px solid var(--ds-border)',
                        }}
                      />
                    ) : (
                      <span key={aIdx} className="ds-chat-att-chip">
                        <Glyph name="attach" size={13} />
                        <span>{att.filename}</span>
                      </span>
                    ),
                  )}
                </div>
              ) : null}
              <div className={`ds-chat-user-bubble${platform === 'android' ? ' is-android' : ''}`}>
                {msg.text}
              </div>
              {msg.steered ? (
                <div className="ds-chat-user-meta">
                  <span className="ds-chat-steered">
                    <Glyph name="steer" size={12} />
                    <span>Queued</span>
                  </span>
                </div>
              ) : null}
            </article>
          </div>
        )
      }

      const gate = parseChatGate(msg.text)
      const isLatest = msg.id === lastMessageId

      if (gate.kind === 'billing') {
        return (
          <div className={wrapClass}>
            <article className="ds-chat-assistant">
              <ChatBillingCard
                checkoutUrls={gate.checkoutUrls}
                isLatest={isLatest}
                onAutoStart={handleContinueAfterGate}
              />
            </article>
          </div>
        )
      }

      if (gate.kind === 'connections') {
        return (
          <div className={wrapClass}>
            <article className="ds-chat-assistant">
              <ChatConnectionsCard isLatest={isLatest} onAutoStart={handleContinueAfterGate} />
            </article>
          </div>
        )
      }

      const mentionedApp = matchMentionedApp(msg.text, apps)
      return (
        <div className={wrapClass}>
          <article className="ds-chat-assistant">
            {msg.working ? <ActiveBuildPill onStop={() => void stopChatMessage()} /> : null}
            <ToolStepsDisclosure steps={msg.toolSteps} />
            <div className="ds-chat-assistant-body">
              <MessageMarkdown text={msg.text} />
            </div>

            {mentionedApp && !msg.working ? (
              <button
                type="button"
                className="ds-btn ds-chat-app-link"
                aria-label={`Open ${mentionedApp.name}`}
                onClick={() => {
                  hapticSelection()
                  selectApp(mentionedApp.slug, true)
                }}
              >
                <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
                  <AppGlyphTile name={mentionedApp.name} slug={mentionedApp.slug} size={30} />
                  <div className="ds-row" style={{ minWidth: 0 }}>
                    <span
                      className="ds-truncate"
                      style={{ fontSize: 13.5, fontWeight: 630, color: 'var(--ds-ink)' }}
                    >
                      {mentionedApp.name}
                    </span>
                    <span className="ds-row" style={{ gap: 5 }}>
                      {CONSUMER_KEYS.filter((p) => mentionedApp.platforms.includes(p)).map((p) => (
                        <PlatformIcon key={p} platform={p} size={12} />
                      ))}
                    </span>
                  </div>
                </div>
                <Glyph name="chevron-right" size={14} color="var(--ds-ink-muted)" />
              </button>
            ) : null}

            {!msg.working ? (
              <div className="ds-chat-actions">
                <button
                  type="button"
                  className="ds-btn ds-chat-mini-btn"
                  aria-label="Copy response"
                  onClick={() => void handleCopy(msg.id, msg.text)}
                >
                  <Glyph name={copiedId === msg.id ? 'check' : 'copy'} size={13} />
                </button>
                <button
                  type="button"
                  className="ds-btn ds-chat-mini-btn"
                  aria-label="Report response"
                  disabled={reportedId === msg.id}
                  onClick={() => void handleReport(msg.id, msg.text)}
                >
                  <Glyph name={reportedId === msg.id ? 'check' : 'flag'} size={12.5} />
                </button>
              </div>
            ) : null}
          </article>
        </div>
      )
    },
    [
      apps,
      compact,
      copiedId,
      handleContinueAfterGate,
      handleCopy,
      handleReport,
      lastMessageId,
      reportedId,
      selectApp,
      stopChatMessage,
    ],
  )

  const headerNode = hasMoreMessages ? (
    <div className="ds-chat-earlier">
      <button
        type="button"
        className="ds-btn ds-secondary-pill ds-chat-earlier-btn"
        aria-label="Load earlier messages"
        disabled={loadingEarlier}
        onClick={() => {
          hapticSelection()
          loadEarlierMessages()
        }}
      >
        {loadingEarlier ? <DisposablInlineLoader /> : <Glyph name="history" size={13} />}
        <span>+{remainingEarlierCount || 5}</span>
      </button>
    </div>
  ) : null

  const footerNode =
    chatActive && !hasWorkingAssistant ? (
      <div className={`ds-chat-msg-wrap${compact ? ' is-compact' : ''}`}>
        <ActiveBuildPill onStop={() => void stopChatMessage()} />
      </div>
    ) : null

  const isFirstScreen = !chatLoading && messages.length === 0 && !chatActive

  const handleScrollBottom = useCallback(() => {
    setShowScrollBottom(false)
    listRef.current?.scrollToEnd({ animated: true })
  }, [])

  return (
    <section aria-label="Chat workspace" className="ds-chat-root">
      {chatLoading ? (
        <div className="ds-chat-loading">
          <DisposablLoader label="Loading messages" />
        </div>
      ) : isFirstScreen ? (
        <FirstScreenHero onSelectRecipe={setChatDraft} />
      ) : (
        <VirtualList
          ref={listRef}
          items={messages}
          itemKey={(m) => m.key}
          estimatedRowHeight={116}
          followEnd
          keyboardDismissMode="interactive"
          onScroll={(e) => {
            const away = e.followingEnd === false
            setShowScrollBottom((prev) => (prev === away ? prev : away))
          }}
          prefetchItem={(m) =>
            m.role === 'assistant' && m.text ? { markdown: m.text } : undefined
          }
          renderItem={renderMessage}
          header={headerNode}
          footer={footerNode}
          style={{ flex: 1, minHeight: 0, width: '100%' }}
          contentStyle={{
            padding: compact ? '14px 14px 18px' : '16px 16px 22px',
            boxSizing: 'border-box',
          }}
        />
      )}

      <ChatComposer
        compact={compact}
        isFirstScreen={isFirstScreen}
        showScrollBottom={!isFirstScreen && showScrollBottom}
        onScrollBottom={handleScrollBottom}
        onFocusInput={() => {
          if (!isFirstScreen) listRef.current?.scrollToEnd({ animated: true })
        }}
      />
    </section>
  )
}
