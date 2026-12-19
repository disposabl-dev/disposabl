import { platform } from 'one'
import { TextArea, VirtualList } from 'one/ui'
import { useCallback, useEffect, useMemo, useState } from 'react'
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
  DsGlass,
} from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'
import { FactorySetupCard } from '../home/FactorySetupCard'
import { useChatDraft, useChatMessages, useWorkspace } from '../shell/WorkspaceContext'
import { DictationButton, DictationStatusBar } from './DictationControls'
import { MessageMarkdown } from './MessageMarkdown'

const CONSUMER_PLATFORMS: readonly PlatformKey[] = ['web', 'ios', 'android', 'macos']
const STARTER_PROMPTS = [
  {
    label: 'Secret Santa',
    icon: 'gift' as const,
    prompt: 'Build a Secret Santa gift exchange app with wishlists and budget rules',
  },
  {
    label: 'Habit Streaks',
    icon: 'flame' as const,
    prompt: 'Build a minimal habit tracker with daily streaks and OLED dark mode',
  },
  {
    label: 'Holiday Menu',
    icon: 'meal' as const,
    prompt: 'Build a Christmas dinner planner with shared recipes and grocery list',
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

function ChatComposer({ compact }: { compact: boolean }) {
  const { chatActive, sendChatMessage, generateUploadUrl, showToast } = useWorkspace()
  const { chatDraft, setChatDraft } = useChatDraft()
  const [pendingFiles, setPendingFiles] = useState<PendingAttachment[]>([])
  const [sending, setSending] = useState(false)
  const voice = useDictation(setChatDraft)

  const expanded =
    pendingFiles.length > 0 ||
    voice.active ||
    Boolean(voice.error) ||
    chatDraft.includes('\n') ||
    chatDraft.length > (compact ? 30 : 54)

  const handlePickFiles = async () => {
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

  const outerClass = compact
    ? 'ds-chat-composer-outer is-compact'
    : `ds-chat-composer-outer ds-chat-composer-wrap${platform === 'ios' ? ' is-ios-lift' : ''}`

  return (
    <div className={outerClass}>
      <DsGlass interactive className={`ds-chat-composer-card${expanded ? ' is-expanded' : ''}`}>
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

        <DictationStatusBar
          phase={voice.phase}
          transcript={voice.transcript}
          error={voice.error}
          onCancel={voice.cancel}
          onDismiss={voice.dismiss}
        />

        <div className={`ds-chat-composer-row${expanded ? ' is-expanded' : ''}`}>
          <button
            type="button"
            className="ds-btn ds-chat-attach-btn"
            aria-label="Attach files"
            onClick={() => void handlePickFiles()}
          >
            <span className="ds-badge-host">
              <Glyph name="plus" size={19} />
              {pendingFiles.length > 0 ? (
                <span
                  className="ds-super-badge"
                  style={{ backgroundColor: 'var(--ds-inverse)', color: 'var(--ds-inverse-ink)' }}
                >
                  {pendingFiles.length}
                </span>
              ) : null}
            </span>
          </button>

          <TextArea
            aria-label="Chat message"
            placeholder={chatActive ? 'Steer build…' : 'Ask Disposabl…'}
            value={chatDraft}
            onValueChange={setChatDraft}
            className="ds-chat-textarea"
          />

          <DictationButton
            phase={voice.phase}
            disabled={sending}
            size={36}
            onPress={() => void voice.toggle()}
          />

          <button
            type="button"
            className="ds-btn ds-chat-send-btn"
            aria-label="Send message"
            disabled={
              sending || (!chatDraft.trim() && !voice.transcript.trim() && !pendingFiles.length)
            }
            onClick={() => void handleSend()}
          >
            {sending ? <DisposablInlineLoader /> : <Glyph name="send" size={16} />}
          </button>
        </div>
      </DsGlass>
    </div>
  )
}

export function ChatScreen({
  compact = false,
  onOpenSplit,
}: {
  compact?: boolean
  onOpenSplit?: () => void
}) {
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
    activeApp,
    selectApp,
    openPlans,
    showToast,
  } = useWorkspace()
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

  const hasWorkingAssistant = useMemo(
    () => messages.some((m) => m.role === 'assistant' && m.working),
    [messages],
  )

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
              <div className="ds-chat-user-meta">
                {msg.steered ? (
                  <span className="ds-chat-steered">
                    <Glyph name="steer" size={12} />
                    <span>Queued</span>
                  </span>
                ) : null}
                <button
                  type="button"
                  className="ds-btn ds-chat-mini-btn"
                  aria-label="Copy message"
                  onClick={() => void handleCopy(msg.id, msg.text)}
                >
                  <Glyph name={copiedId === msg.id ? 'check' : 'copy'} size={12.5} />
                </button>
              </div>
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

            {/out of credits/i.test(msg.text) ? (
              <div className="ds-chat-credit-card">
                <div className="ds-row" style={{ minWidth: 0 }}>
                  <Glyph name="credit" size={15} color="var(--ds-coral)" />
                  <span style={{ fontSize: 13.5, fontWeight: 650, color: 'var(--ds-ink)' }}>
                    Out of credits
                  </span>
                </div>
                <button
                  type="button"
                  className="ds-btn ds-coral-pill ds-pill-sm"
                  onClick={openPlans}
                  style={{ flexShrink: 0 }}
                >
                  <span>$5 Top up</span>
                </button>
              </div>
            ) : null}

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
                      {CONSUMER_PLATFORMS.filter((p) => mentionedApp.platforms.includes(p)).map(
                        (p) => (
                          <PlatformIcon key={p} platform={p} size={12} />
                        ),
                      )}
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
      handleCopy,
      handleReport,
      openPlans,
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

  const footerNode = (
    <div className={`ds-chat-msg-wrap${compact ? ' is-compact' : ''}`} style={{ gap: 14 }}>
      {chatActive && !hasWorkingAssistant ? (
        <ActiveBuildPill onStop={() => void stopChatMessage()} />
      ) : null}
      <FactorySetupCard compact />
    </div>
  )

  const emptyNode = chatLoading ? (
    <div className="ds-chat-loading">
      <DisposablLoader label="Loading messages" />
    </div>
  ) : !chatActive ? (
    <div className="ds-chat-empty">
      <DisposablMark size={42} />
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
        {STARTER_PROMPTS.map((s) => (
          <button
            key={s.label}
            type="button"
            className="ds-btn ds-secondary-pill"
            onClick={() => void sendChatMessage(s.prompt)}
            style={{ minHeight: 34, padding: '0 12px', fontSize: 13, gap: 7 }}
          >
            <Glyph name={s.icon} size={14} />
            <span>{s.label}</span>
          </button>
        ))}
      </div>
    </div>
  ) : null

  return (
    <section aria-label="Chat workspace" className="ds-chat-root">
      {!compact && activeApp && onOpenSplit ? (
        <button
          type="button"
          className="ds-btn ds-chat-strip"
          aria-label={`Preview ${activeApp.name}`}
          onClick={() => {
            hapticSelection()
            onOpenSplit()
          }}
        >
          <div className="ds-row" style={{ gap: 9, minWidth: 0 }}>
            <AppGlyphTile name={activeApp.name} slug={activeApp.slug} size={22} />
            <div className="ds-truncate ds-chat-strip-title">{activeApp.name}</div>
          </div>
          <Glyph name="chevron-right" size={14} color="var(--ds-ink-muted)" />
        </button>
      ) : null}

      <VirtualList
        items={messages}
        itemKey={(m) => m.key}
        estimatedRowHeight={120}
        followEnd
        prefetchItem={(m) => (m.role === 'assistant' && m.text ? { markdown: m.text } : undefined)}
        renderItem={renderMessage}
        header={headerNode}
        footer={footerNode}
        empty={emptyNode}
        style={{ flex: 1, minHeight: 0, width: '100%' }}
        contentStyle={{
          padding: compact ? '12px 14px 20px' : '14px 16px 24px',
          boxSizing: 'border-box',
        }}
      />

      <ChatComposer compact={compact} />
    </section>
  )
}
