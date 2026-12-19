import { One } from 'one'
import * as UI from 'one/ui'
import { useEffect, useMemo, useRef, useState } from 'react'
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
import { useChatDraft, useWorkspace } from '../shell/WorkspaceContext'
import { DictationButton, DictationStatusBar } from './DictationControls'
import { MessageMarkdown } from './MessageMarkdown'

type PendingAttachment = {
  id: string
  filename: string
  mediaType: string
  uri: string
  kind: 'image' | 'video' | 'file'
}

const CONSUMER_PLATFORMS: readonly PlatformKey[] = ['web', 'ios', 'android', 'macos']

function inferKind(mime?: string, name?: string): 'image' | 'video' | 'file' {
  const m = (mime ?? '').toLowerCase()
  const n = (name ?? '').toLowerCase()
  if (m.startsWith('image/') || /\.(png|jpe?g|webp|gif|avif|heic)$/.test(n)) return 'image'
  if (m.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/.test(n)) return 'video'
  return 'file'
}

function matchMentionedApp(text: string, apps: AppItem[]): AppItem | null {
  const lower = text.toLowerCase()
  for (const app of apps) {
    if (lower.includes(app.name.toLowerCase()) || lower.includes(app.slug.toLowerCase())) {
      return app
    }
  }
  return null
}

function isOutOfCreditsNotice(text: string): boolean {
  return /out of credits/i.test(text)
}

function ActiveBuildPill({ onStop }: { onStop?: () => void }) {
  const [tickSec, setTickSec] = useState(1)
  useEffect(() => {
    setTickSec(1)
    const timer = setInterval(() => setTickSec((s) => s + 1), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <div
      role="status"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        width: '100%',
        paddingBlock: 4,
      }}
    >
      <span
        style={{ flex: 1, height: 1, backgroundColor: 'var(--ds-border)' }}
        aria-hidden="true"
      />
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 7,
          color: 'var(--ds-ink-muted)',
          fontSize: 12,
          fontWeight: 550,
          fontVariantNumeric: 'tabular-nums',
          flexShrink: 0,
        }}
      >
        <DisposablInlineLoader />
        <span>Working · {formatDuration(tickSec)}</span>
        {onStop ? (
          <button
            type="button"
            className="ds-btn"
            aria-label="Stop building"
            onClick={onStop}
            style={{
              width: 22,
              height: 22,
              borderRadius: 999,
              backgroundColor: 'var(--ds-error-soft)',
              color: 'var(--ds-error)',
            }}
          >
            <Glyph name="stop" size={9.5} />
          </button>
        ) : null}
      </span>
      <span
        style={{ flex: 1, height: 1, backgroundColor: 'var(--ds-border)' }}
        aria-hidden="true"
      />
    </div>
  )
}

function ToolStepsDisclosure({ steps }: { steps: ChatMessageItem['toolSteps'] }) {
  const [open, setOpen] = useState(false)
  if (steps.length === 0) return null
  const hasError = steps.some((s) => s.exitCode !== undefined && s.exitCode !== 0)
  const isRunning = steps.some(
    (s) => s.state === 'input-streaming' || s.state === 'input-available',
  )
  const label = `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`

  return (
    <div>
      <button
        type="button"
        className="ds-btn"
        aria-label={`Toggle ${label}`}
        aria-expanded={open}
        onClick={() => {
          One.Haptics.selection()
          setOpen((v) => !v)
        }}
        style={{
          minHeight: 24,
          padding: '0 2px',
          borderRadius: 6,
          backgroundColor: 'transparent',
          color: 'var(--ds-ink-muted)',
          fontSize: 12,
          fontWeight: 550,
          gap: 5,
          fontVariantNumeric: 'tabular-nums',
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
        <div
          style={{
            marginTop: 6,
            padding: '9px 11px',
            borderRadius: 14,
            backgroundColor: 'var(--ds-surface)',
            border: '1px solid var(--ds-border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          {steps.map((step, i) => (
            <div
              key={i}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 12,
                color: 'var(--ds-ink-secondary)',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 999,
                  flexShrink: 0,
                  backgroundColor:
                    step.exitCode && step.exitCode !== 0 ? 'var(--ds-error)' : 'var(--ds-emerald)',
                }}
              />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {step.command || step.name}
              </span>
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

  const expandedComposer =
    pendingFiles.length > 0 ||
    voice.active ||
    Boolean(voice.error) ||
    chatDraft.includes('\n') ||
    chatDraft.length > (compact ? 30 : 54)

  const handlePickFiles = async () => {
    try {
      const picked = await One.DocumentPicker.getDocument({
        type: ['image/*', 'application/pdf', 'text/*', 'audio/*'],
        multiple: true,
      })
      if (!picked || picked.canceled || !picked.assets?.length) return
      const next: PendingAttachment[] = []
      for (const asset of picked.assets) {
        if (pendingFiles.length + next.length >= 5) break
        const name = asset.name || 'Attachment'
        const mediaType = asset.mimeType || 'application/octet-stream'
        next.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          filename: name,
          mediaType,
          uri: asset.uri,
          kind: inferKind(mediaType, name),
        })
      }
      if (next.length > 0) setPendingFiles((prev) => [...prev, ...next].slice(0, 5))
    } catch {
      showToast('File picker unavailable', 'error')
    }
  }

  const handleSend = async () => {
    if (sending) return
    const spoken = voice.flush()
    const text = joinSpeech(chatDraft, spoken).trim()
    if (!text && pendingFiles.length === 0) return

    setSending(true)
    const filesToSend = pendingFiles
    setChatDraft('')
    setPendingFiles([])
    One.Haptics.impact('medium')

    try {
      const uploaded = await Promise.all(
        filesToSend.map(async (item) => {
          const target = await generateUploadUrl(item.mediaType)
          if (!target) {
            return {
              fileId: item.id,
              filename: item.filename,
              previewUrl: item.uri,
              kind: item.kind,
            }
          }
          const blob = await fetch(item.uri).then((r) => r.blob())
          const res = await fetch(target.url, {
            method: target.method,
            headers: { 'Content-Type': target.contentType },
            body: blob,
          })
          if (!res.ok) throw new Error('Upload failed')
          let storageId: string | undefined
          if (target.method === 'POST') {
            const body = (await res.json()) as { storageId?: string }
            storageId = body.storageId
          }
          return {
            fileId: target.fileId,
            storageId,
            filename: item.filename,
            previewUrl: item.uri,
            kind: item.kind,
          }
        }),
      )

      const result = await sendChatMessage(text, uploaded)
      if (result?.steered) {
        showToast('Queued — steering active build')
      }
    } catch {
      setChatDraft(text)
      setPendingFiles(filesToSend)
      showToast('Could not send message', 'error')
    } finally {
      setSending(false)
    }
  }

  const iosTabBarLift = One.platform === 'ios' && !compact
  return (
    <div
      className={compact ? undefined : 'ds-chat-composer-wrap'}
      style={{
        padding: compact
          ? '6px 12px 14px'
          : iosTabBarLift
            ? '8px 14px calc(76px + env(safe-area-inset-bottom, 0px))'
            : undefined,
        width: '100%',
        maxWidth: compact ? '100%' : 752,
        marginInline: 'auto',
        boxSizing: 'border-box',
        flexShrink: 0,
      }}
    >
      <DsGlass
        interactive
        style={{
          borderRadius: expandedComposer ? 22 : 26,
          border: '1px solid var(--ds-border-strong)',
          boxShadow: '0 8px 26px light-dark(rgba(15,23,42,0.08), rgba(0,0,0,0.5))',
          padding: expandedComposer ? '10px 10px 8px 12px' : '6px 6px 6px 8px',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        {pendingFiles.length > 0 ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {pendingFiles.map((att) => (
              <div
                key={att.id}
                style={{
                  position: 'relative',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: att.kind === 'image' ? 0 : '6px 10px',
                  borderRadius: 12,
                  backgroundColor: 'var(--ds-surface-2)',
                  border: '1px solid var(--ds-border)',
                }}
              >
                {att.kind === 'image' ? (
                  <img
                    src={att.uri}
                    alt={att.filename}
                    style={{ width: 50, height: 50, objectFit: 'cover', borderRadius: 11 }}
                  />
                ) : (
                  <>
                    <Glyph name="attach" size={13} />
                    <span
                      style={{
                        fontSize: 12,
                        maxWidth: 120,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {att.filename}
                    </span>
                  </>
                )}
                <button
                  type="button"
                  className="ds-btn"
                  aria-label={`Remove ${att.filename}`}
                  onClick={() => setPendingFiles((p) => p.filter((x) => x.id !== att.id))}
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 999,
                    backgroundColor: 'rgba(0,0,0,0.72)',
                    color: '#ffffff',
                    position: att.kind === 'image' ? 'absolute' : 'static',
                    top: -5,
                    right: -5,
                  }}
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

        <div
          style={{
            display: 'flex',
            alignItems: expandedComposer ? 'flex-end' : 'center',
            gap: 7,
          }}
        >
          <button
            type="button"
            className="ds-btn"
            aria-label="Attach files"
            onClick={() => void handlePickFiles()}
            style={{
              width: 36,
              height: 36,
              borderRadius: 999,
              color: 'var(--ds-ink-secondary)',
              flexShrink: 0,
            }}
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

          <UI.TextArea
            aria-label="Chat message"
            placeholder={chatActive ? 'Steer build…' : 'Ask Disposabl…'}
            value={chatDraft}
            onValueChange={setChatDraft}
            style={{
              flex: 1,
              border: 0,
              outline: 'none',
              backgroundColor: 'transparent',
              color: 'var(--ds-ink)',
              fontSize: 15,
              lineHeight: 1.4,
              minHeight: 36,
              maxHeight: 112,
              padding: '7px 0',
              fontFamily: 'var(--app-font)',
            }}
          />

          <DictationButton
            phase={voice.phase}
            disabled={sending}
            size={36}
            onPress={() => void voice.toggle()}
          />

          <button
            type="button"
            className="ds-btn"
            aria-label="Send message"
            disabled={
              sending ||
              (!chatDraft.trim() && !voice.transcript.trim() && pendingFiles.length === 0)
            }
            onClick={() => void handleSend()}
            style={{
              width: 34,
              height: 34,
              borderRadius: 999,
              backgroundColor: 'var(--ds-inverse)',
              color: 'var(--ds-inverse-ink)',
              flexShrink: 0,
            }}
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
    chatActive,
    chatLoading,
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
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const prevMsgCountRef = useRef(messages.length)
  const prevLastIdRef = useRef(messages[messages.length - 1]?.id)

  const lastMessageId = messages[messages.length - 1]?.id
  useEffect(() => {
    if (
      lastMessageId &&
      lastMessageId !== prevLastIdRef.current &&
      messages.length >= prevMsgCountRef.current
    ) {
      const el = scrollContainerRef.current
      if (el) el.scrollTop = el.scrollHeight
    }
    prevLastIdRef.current = lastMessageId
    prevMsgCountRef.current = messages.length
  }, [lastMessageId, messages.length])

  const handleCopy = async (id: string, text: string) => {
    try {
      await One.Clipboard.setString(text)
      One.Haptics.selection()
      setCopiedId(id)
      showToast('Copied', 'success')
      setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 1600)
    } catch {
      showToast('Could not copy', 'error')
    }
  }

  const handleReport = async (id: string, text: string) => {
    try {
      One.Haptics.selection()
      await reportContent(id, text)
      setReportedId(id)
      showToast('Response reported for review', 'success')
    } catch {
      showToast('Could not submit report', 'error')
    }
  }

  const hasWorkingAssistant = useMemo(
    () => messages.some((m) => m.role === 'assistant' && m.working),
    [messages],
  )

  return (
    <section
      aria-label="Chat workspace"
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        position: 'relative',
        width: '100%',
      }}
    >
      {/* Active App Context Strip (single tap opens preview; no duplicate split icon!) */}
      {!compact && activeApp && onOpenSplit ? (
        <button
          type="button"
          className="ds-btn"
          aria-label={`Preview ${activeApp.name}`}
          onClick={() => {
            One.Haptics.selection()
            onOpenSplit()
          }}
          style={{
            padding: '7px 14px',
            borderBottom: '1px solid var(--ds-border)',
            backgroundColor: 'var(--ds-bg)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexShrink: 0,
            width: '100%',
            textAlign: 'left',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
            <AppGlyphTile name={activeApp.name} slug={activeApp.slug} size={22} />
            <div
              style={{
                fontSize: 13,
                fontWeight: 620,
                color: 'var(--ds-ink)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                minWidth: 0,
              }}
            >
              {activeApp.name}
            </div>
          </div>
          <Glyph name="chevron-right" size={14} color="var(--ds-ink-muted)" />
        </button>
      ) : null}

      <div
        ref={scrollContainerRef}
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: compact ? '12px 14px 32px' : '14px 16px 36px',
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: compact ? '100%' : 720,
            marginInline: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
            minHeight: '100%',
          }}
        >
          {/* Compact Earlier Messages Pill */}
          {hasMoreMessages ? (
            <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 2 }}>
              <button
                type="button"
                className="ds-btn ds-secondary-pill"
                aria-label="Load earlier messages"
                disabled={loadingEarlier}
                onClick={() => {
                  One.Haptics.selection()
                  loadEarlierMessages()
                }}
                style={{
                  minHeight: 30,
                  padding: '0 10px',
                  fontSize: 12,
                  fontWeight: 650,
                  gap: 5,
                  color: 'var(--ds-ink-secondary)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {loadingEarlier ? <DisposablInlineLoader /> : <Glyph name="history" size={13} />}
                <span>+{remainingEarlierCount || 5}</span>
              </button>
            </div>
          ) : null}

          {chatLoading && messages.length === 0 ? (
            <div
              style={{
                flex: 1,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 40,
              }}
            >
              <DisposablLoader label="Loading messages" />
            </div>
          ) : null}

          {!chatLoading && messages.length === 0 && !chatActive ? (
            <div
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 18,
                padding: '44px 12px',
              }}
            >
              <DisposablMark size={42} />
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
                {[
                  {
                    label: 'Secret Santa',
                    icon: 'gift' as const,
                    prompt:
                      'Build a Secret Santa gift exchange app with wishlists and budget rules',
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
                ].map((s) => (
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
          ) : null}

          {/* Messages */}
          {messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <article
                  key={msg.key}
                  style={{
                    alignSelf: 'flex-end',
                    maxWidth: compact ? '88%' : '76%',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-end',
                    gap: 5,
                  }}
                >
                  {msg.attachments.length > 0 ? (
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        justifyContent: 'flex-end',
                        gap: 8,
                      }}
                    >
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
                          <span
                            key={aIdx}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              padding: '6px 10px',
                              borderRadius: 12,
                              backgroundColor: 'var(--ds-surface-2)',
                              border: '1px solid var(--ds-border)',
                              fontSize: 12,
                            }}
                          >
                            <Glyph name="attach" size={13} />
                            <span>{att.filename}</span>
                          </span>
                        ),
                      )}
                    </div>
                  ) : null}

                  <div
                    style={{
                      backgroundColor:
                        One.platform === 'android'
                          ? 'var(--ds-bubble-m3)'
                          : 'var(--ds-bubble-user)',
                      color: 'var(--ds-bubble-user-ink)',
                      padding: '10px 14px',
                      borderRadius: '20px 20px 6px 20px',
                      fontSize: 15,
                      fontWeight: 400,
                      lineHeight: 1.5,
                      whiteSpace: 'pre-wrap',
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {msg.text}
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 11.5,
                      color: 'var(--ds-ink-muted)',
                      paddingInline: 2,
                    }}
                  >
                    {msg.steered ? (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          color: 'var(--ds-blue)',
                          fontWeight: 600,
                        }}
                      >
                        <Glyph name="steer" size={12} />
                        <span>Queued</span>
                      </span>
                    ) : null}
                    <button
                      type="button"
                      className="ds-btn"
                      aria-label="Copy message"
                      onClick={() => void handleCopy(msg.id, msg.text)}
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: 999,
                        color: 'var(--ds-ink-muted)',
                        opacity: 0.72,
                      }}
                    >
                      <Glyph name={copiedId === msg.id ? 'check' : 'copy'} size={12.5} />
                    </button>
                  </div>
                </article>
              )
            }

            const mentionedApp = matchMentionedApp(msg.text, apps)
            const creditPrompt = isOutOfCreditsNotice(msg.text)

            return (
              <article
                key={msg.key}
                style={{
                  alignSelf: 'stretch',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 7,
                }}
              >
                {msg.working ? <ActiveBuildPill onStop={() => void stopChatMessage()} /> : null}

                <ToolStepsDisclosure steps={msg.toolSteps} />

                <div
                  style={{
                    fontSize: 15,
                    fontWeight: 400,
                    lineHeight: 1.54,
                    color: 'var(--ds-ink)',
                    overflowWrap: 'anywhere',
                  }}
                >
                  <MessageMarkdown text={msg.text} />
                </div>

                {/* Compact Out-of-Credits Card */}
                {creditPrompt ? (
                  <div
                    style={{
                      marginTop: 2,
                      padding: '10px 12px',
                      borderRadius: 16,
                      backgroundColor: 'var(--ds-surface)',
                      border: '1px solid var(--ds-coral)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                      <Glyph name="credit" size={15} color="var(--ds-coral)" />
                      <span style={{ fontSize: 13.5, fontWeight: 650, color: 'var(--ds-ink)' }}>
                        Out of credits
                      </span>
                    </div>
                    <button
                      type="button"
                      className="ds-btn ds-coral-pill"
                      onClick={openPlans}
                      style={{ minHeight: 32, padding: '0 12px', fontSize: 12.5, flexShrink: 0 }}
                    >
                      <span>$5 Top up</span>
                    </button>
                  </div>
                ) : null}

                {/* Subtle Inline App Row (Zero Nested Heavy Card) */}
                {mentionedApp && !msg.working ? (
                  <button
                    type="button"
                    className="ds-btn"
                    aria-label={`Open ${mentionedApp.name}`}
                    onClick={() => {
                      One.Haptics.selection()
                      selectApp(mentionedApp.slug, true)
                    }}
                    style={{
                      marginTop: 2,
                      padding: '8px 10px',
                      borderRadius: 12,
                      backgroundColor: 'var(--ds-surface)',
                      border: '1px solid var(--ds-border)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      width: '100%',
                      maxWidth: 360,
                      textAlign: 'left',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        minWidth: 0,
                        flex: 1,
                      }}
                    >
                      <AppGlyphTile name={mentionedApp.name} slug={mentionedApp.slug} size={30} />
                      <div style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span
                          style={{
                            fontSize: 13.5,
                            fontWeight: 630,
                            color: 'var(--ds-ink)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {mentionedApp.name}
                        </span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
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
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                      color: 'var(--ds-ink-muted)',
                    }}
                  >
                    <button
                      type="button"
                      className="ds-btn"
                      aria-label="Copy response"
                      onClick={() => void handleCopy(msg.id, msg.text)}
                      style={{
                        width: 26,
                        height: 26,
                        borderRadius: 999,
                        color: 'var(--ds-ink-muted)',
                        opacity: 0.72,
                      }}
                    >
                      <Glyph name={copiedId === msg.id ? 'check' : 'copy'} size={13} />
                    </button>
                    <button
                      type="button"
                      className="ds-btn"
                      aria-label="Report response"
                      disabled={reportedId === msg.id}
                      onClick={() => void handleReport(msg.id, msg.text)}
                      style={{
                        width: 26,
                        height: 26,
                        borderRadius: 999,
                        color: 'var(--ds-ink-muted)',
                        opacity: 0.72,
                      }}
                    >
                      <Glyph name={reportedId === msg.id ? 'check' : 'flag'} size={12.5} />
                    </button>
                  </div>
                ) : null}
              </article>
            )
          })}

          {chatActive && !hasWorkingAssistant ? (
            <ActiveBuildPill onStop={() => void stopChatMessage()} />
          ) : null}

          <FactorySetupCard compact />
        </div>
      </div>

      <ChatComposer compact={compact} />
    </section>
  )
}
