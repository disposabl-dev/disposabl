import { One } from 'one'
import * as UI from 'one/ui'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  formatDuration,
  type AppItem,
  type ChatMessageItem,
  type PlatformKey,
} from '../../lib/types'
import { DisposablInlineLoader, DisposablLoader, DisposablMark, DsGlass } from '../design/Brand'
import { Glyph, PlatformStatusGlyph } from '../design/Icons'
import { artworkForSlug } from '../design/showcaseAssets'
import { useWorkspace } from '../shell/WorkspaceContext'
import { joinSpeech, useDictation } from '../../lib/useDictation'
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

function formatClockTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  } catch {
    return ''
  }
}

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

function WorkDivider({
  working,
  seconds,
  onStop,
}: {
  working: boolean
  seconds: number
  onStop?: () => void
}) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        marginBlock: 6,
        color: 'var(--ds-ink-muted)',
        fontSize: 12,
        fontWeight: 550,
      }}
    >
      <span style={{ flex: 1, height: 1, backgroundColor: 'var(--ds-border)' }} />
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
        {working ? <DisposablInlineLoader /> : null}
        <span>
          {working
            ? `Working for ${formatDuration(seconds)}`
            : `Worked for ${formatDuration(seconds)}`}
        </span>
        {working && onStop ? (
          <button
            type="button"
            className="ds-btn"
            aria-label="Stop building"
            onClick={onStop}
            style={{
              width: 24,
              height: 24,
              borderRadius: 999,
              backgroundColor: 'var(--ds-error-soft)',
              color: 'var(--ds-error)',
            }}
          >
            <Glyph name="stop" size={11} />
          </button>
        ) : null}
      </span>
      <span style={{ flex: 1, height: 1, backgroundColor: 'var(--ds-border)' }} />
    </div>
  )
}

function ToolStepsPill({ steps }: { steps: ChatMessageItem['toolSteps'] }) {
  const [open, setOpen] = useState(false)
  if (steps.length === 0) return null
  const hasError = steps.some((s) => s.exitCode !== undefined && s.exitCode !== 0)
  const isRunning = steps.some(
    (s) => s.state === 'input-streaming' || s.state === 'input-available',
  )
  const dotColor = hasError
    ? 'var(--ds-error)'
    : isRunning
      ? 'var(--ds-amber)'
      : 'var(--ds-emerald)'

  return (
    <div style={{ marginBottom: 8 }}>
      <button
        type="button"
        className="ds-btn"
        aria-label={`Toggle ${steps.length} build steps`}
        aria-expanded={open}
        onClick={() => {
          One.Haptics.selection()
          setOpen((v) => !v)
        }}
        style={{
          minHeight: 30,
          padding: '0 10px',
          borderRadius: 999,
          backgroundColor: 'var(--ds-surface-2)',
          border: '1px solid var(--ds-border)',
          color: 'var(--ds-ink-secondary)',
          fontSize: 12,
          fontWeight: 600,
          gap: 6,
        }}
      >
        <span
          className={isRunning ? 'ds-pulse' : undefined}
          style={{ width: 7, height: 7, borderRadius: 999, backgroundColor: dotColor }}
        />
        <Glyph name="terminal" size={13} />
        <span style={{ fontVariantNumeric: 'tabular-nums' }}>{steps.length}</span>
        <Glyph name={open ? 'chevron-down' : 'chevron-right'} size={13} />
      </button>

      {open ? (
        <div
          style={{
            marginTop: 6,
            padding: '8px 10px',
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
    generateUploadUrl,
    chatDraft,
    setChatDraft,
    apps,
    selectApp,
    connections,
    connectProvider,
    isAuthenticated,
    showToast,
  } = useWorkspace()

  const [pendingFiles, setPendingFiles] = useState<PendingAttachment[]>([])
  const [sending, setSending] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [tickSec, setTickSec] = useState(1)
  const voice = useDictation(setChatDraft)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const prevMsgCountRef = useRef(messages.length)
  const prevLastIdRef = useRef(messages[messages.length - 1]?.id)

  useEffect(() => {
    if (!chatActive) {
      setTickSec(1)
      return
    }
    const timer = setInterval(() => setTickSec((s) => s + 1), 1000)
    return () => clearInterval(timer)
  }, [chatActive])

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

  const expandedComposer =
    pendingFiles.length > 0 ||
    voice.active ||
    Boolean(voice.error) ||
    chatDraft.includes('\n') ||
    chatDraft.length > (compact ? 30 : 54)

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
      const uploaded: Array<{
        fileId: string
        storageId?: string
        filename?: string
        previewUrl?: string
        kind?: 'image' | 'video' | 'file'
      }> = []

      for (const item of filesToSend) {
        const target = await generateUploadUrl(item.mediaType)
        if (!target) {
          uploaded.push({
            fileId: item.id,
            filename: item.filename,
            previewUrl: item.uri,
            kind: item.kind,
          })
          continue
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
        uploaded.push({
          fileId: target.fileId,
          storageId,
          filename: item.filename,
          previewUrl: item.uri,
          kind: item.kind,
        })
      }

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

  const showConnectBanner = isAuthenticated && (!connections.github || !connections.convex)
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
      <div
        ref={scrollContainerRef}
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: compact ? '12px 14px 16px' : '16px 18px 24px',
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
          {/* 5-by-5 Pagination: Load Earlier Messages Pill */}
          {hasMoreMessages ? (
            <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 2 }}>
              <DsGlass style={{ borderRadius: 999 }}>
                <button
                  type="button"
                  className="ds-btn"
                  aria-label="Load earlier messages"
                  disabled={loadingEarlier}
                  onClick={() => {
                    One.Haptics.selection()
                    loadEarlierMessages()
                  }}
                  style={{
                    minHeight: 36,
                    padding: '0 16px',
                    borderRadius: 999,
                    border: '1px solid var(--ds-border)',
                    color: 'var(--ds-ink-secondary)',
                    fontSize: 13,
                    fontWeight: 600,
                    gap: 8,
                  }}
                >
                  {loadingEarlier ? <DisposablInlineLoader /> : <Glyph name="history" size={15} />}
                  <span>Load earlier messages</span>
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      padding: '1px 6px',
                      borderRadius: 999,
                      backgroundColor: 'var(--ds-surface-3)',
                      color: 'var(--ds-ink)',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    +{remainingEarlierCount || 5}
                  </span>
                </button>
              </DsGlass>
            </div>
          ) : messages.length > 5 ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                color: 'var(--ds-ink-muted)',
                fontSize: 11.5,
                paddingBlock: 4,
              }}
            >
              <span style={{ flex: 1, height: 1, backgroundColor: 'var(--ds-border)' }} />
              <span>Start of conversation</span>
              <span style={{ flex: 1, height: 1, backgroundColor: 'var(--ds-border)' }} />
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
                gap: 16,
                padding: '48px 12px',
                textAlign: 'center',
              }}
            >
              <DisposablMark size={44} />
              <h2
                style={{
                  margin: 0,
                  fontSize: compact ? 20 : 24,
                  fontWeight: 700,
                  letterSpacing: '-0.025em',
                }}
              >
                What do you want to build?
              </h2>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
                {[
                  {
                    label: 'Habit tracker',
                    icon: 'flame' as const,
                    prompt: 'Build a minimal habit tracker with daily streaks',
                  },
                  {
                    label: 'Meal planner',
                    icon: 'meal' as const,
                    prompt: 'Build a weekly meal planner with one-tap grocery list',
                  },
                  {
                    label: 'Bill splitter',
                    icon: 'receipt' as const,
                    prompt: 'Build a trip and dinner bill splitter',
                  },
                ].map((s) => (
                  <button
                    key={s.label}
                    type="button"
                    className="ds-btn ds-secondary-pill"
                    onClick={() => void sendChatMessage(s.prompt)}
                    style={{ minHeight: 38, gap: 7 }}
                  >
                    <Glyph name={s.icon} size={15} />
                    <span>{s.label}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {/* Messages */}
          {messages.map((msg, idx) => {
            if (msg.role === 'user') {
              return (
                <article
                  key={msg.key}
                  style={{
                    alignSelf: 'flex-end',
                    maxWidth: compact ? '86%' : '76%',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-end',
                    gap: 6,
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
                      color: 'var(--ds-ink)',
                      padding: '11px 15px',
                      borderRadius: '20px 20px 6px 20px',
                      fontSize: 15,
                      lineHeight: 1.45,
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
                      gap: 8,
                      fontSize: 11.5,
                      color: 'var(--ds-ink-muted)',
                      paddingInline: 4,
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
                        <span>Steered</span>
                      </span>
                    ) : null}
                    <span>{formatClockTime(msg.createdAt)}</span>
                    <button
                      type="button"
                      className="ds-btn"
                      aria-label="Copy message"
                      onClick={() => void handleCopy(msg.id, msg.text)}
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: 6,
                        color: copiedId === msg.id ? 'var(--ds-emerald)' : 'var(--ds-ink-muted)',
                      }}
                    >
                      <Glyph name={copiedId === msg.id ? 'check' : 'copy'} size={13} />
                    </button>
                  </div>
                </article>
              )
            }

            const prevUser = idx > 0 ? messages[idx - 1] : undefined
            const elapsedSec =
              prevUser && msg.createdAt > prevUser.createdAt
                ? Math.max(1, Math.round((msg.createdAt - prevUser.createdAt) / 1000))
                : 12
            const mentioned = matchMentionedApp(msg.text, apps)

            return (
              <article
                key={msg.key}
                style={{
                  width: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <WorkDivider
                  working={msg.working}
                  seconds={msg.working ? tickSec : elapsedSec}
                  onStop={msg.working ? () => void stopChatMessage() : undefined}
                />

                <ToolStepsPill steps={msg.toolSteps} />

                <MessageMarkdown text={msg.text} streaming={msg.working} />

                {mentioned ? (
                  <div
                    style={{
                      marginTop: 6,
                      padding: 10,
                      borderRadius: 18,
                      backgroundColor: 'var(--ds-surface)',
                      border: '1px solid var(--ds-border)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 12,
                    }}
                  >
                    <img
                      src={artworkForSlug(mentioned.slug)}
                      alt=""
                      style={{
                        width: 48,
                        height: 48,
                        borderRadius: 13,
                        objectFit: 'cover',
                        flexShrink: 0,
                      }}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 14.5,
                          fontWeight: 650,
                          letterSpacing: '-0.015em',
                          lineHeight: 1.25,
                        }}
                      >
                        {mentioned.name}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 6 }}>
                        {CONSUMER_PLATFORMS.filter((p) => mentioned.platforms.includes(p)).map(
                          (p) => {
                            const dep = mentioned.deployments.find((d) => d.platform === p)
                            return (
                              <PlatformStatusGlyph
                                key={p}
                                platform={p}
                                status={dep?.status}
                                type={dep?.type}
                                size={22}
                              />
                            )
                          },
                        )}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {onOpenSplit ? (
                        <button
                          type="button"
                          className="ds-btn ds-icon-circle-sm"
                          aria-label={`Inspect ${mentioned.name} in split view`}
                          onClick={() => {
                            selectApp(mentioned.slug, false)
                            onOpenSplit()
                          }}
                        >
                          <Glyph name="split" size={15} />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="ds-btn ds-icon-circle-sm"
                        aria-label={`Open ${mentioned.name}`}
                        onClick={() => selectApp(mentioned.slug, true)}
                      >
                        <Glyph name="external" size={15} />
                      </button>
                    </div>
                  </div>
                ) : null}

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 11.5,
                    color: 'var(--ds-ink-muted)',
                    paddingTop: 2,
                  }}
                >
                  <span>{formatClockTime(msg.createdAt)}</span>
                  <button
                    type="button"
                    className="ds-btn"
                    aria-label="Copy assistant reply"
                    onClick={() => void handleCopy(msg.id, msg.text)}
                    style={{
                      width: 24,
                      height: 24,
                      borderRadius: 6,
                      color: copiedId === msg.id ? 'var(--ds-emerald)' : 'var(--ds-ink-muted)',
                    }}
                  >
                    <Glyph name={copiedId === msg.id ? 'check' : 'copy'} size={13} />
                  </button>
                </div>
              </article>
            )
          })}

          {chatActive && !hasWorkingAssistant ? (
            <WorkDivider working seconds={tickSec} onStop={() => void stopChatMessage()} />
          ) : null}

          {showConnectBanner ? (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 16,
                backgroundColor: 'var(--ds-surface)',
                border: '1px solid var(--ds-border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <span style={{ fontSize: 13, fontWeight: 550, color: 'var(--ds-ink-secondary)' }}>
                Connect accounts to create &amp; ship apps
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                {!connections.github ? (
                  <button
                    type="button"
                    className="ds-btn ds-secondary-pill"
                    onClick={() => {
                      void connectProvider('github').then((f) => {
                        if (f?.url) void One.Linking.open(f.url)
                      })
                    }}
                    style={{ minHeight: 34, padding: '0 12px', fontSize: 12.5 }}
                  >
                    <Glyph name="github" size={15} />
                    <span>GitHub</span>
                  </button>
                ) : null}
                {!connections.convex ? (
                  <button
                    type="button"
                    className="ds-btn ds-secondary-pill"
                    onClick={() => {
                      void connectProvider('convex').then((f) => {
                        if (f?.url) void One.Linking.open(f.url)
                      })
                    }}
                    style={{ minHeight: 34, padding: '0 12px', fontSize: 12.5 }}
                  >
                    <Glyph name="convex" size={15} />
                    <span>Convex</span>
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          <div style={{ height: 4 }} />
        </div>
      </div>

      {/* Floating Expanding Composer */}
      <div
        className={compact ? undefined : 'ds-chat-composer-wrap'}
        style={{
          padding: compact ? '6px 12px 12px' : undefined,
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
            borderRadius: expandedComposer ? 22 : 28,
            border: '1px solid var(--ds-glass-border)',
            boxShadow: '0 10px 30px light-dark(rgba(16,26,50,0.09), rgba(0,0,0,0.55))',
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

          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8 }}>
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
                <Glyph name="plus" size={20} />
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
              placeholder={
                chatActive ? 'Steer or add changes while building…' : 'Message Disposabl…'
              }
              value={chatDraft}
              onValueChange={setChatDraft}
              style={{
                flex: 1,
                border: 0,
                backgroundColor: 'transparent',
                color: 'var(--ds-ink)',
                fontSize: 15,
                lineHeight: 1.45,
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
              aria-label={chatActive ? 'Steer build' : 'Send message'}
              disabled={
                sending ||
                (!chatDraft.trim() && !voice.transcript.trim() && pendingFiles.length === 0)
              }
              onClick={() => void handleSend()}
              style={{
                width: 36,
                height: 36,
                borderRadius: 999,
                backgroundColor: 'var(--ds-inverse)',
                color: 'var(--ds-inverse-ink)',
                flexShrink: 0,
              }}
            >
              {sending ? <DisposablInlineLoader /> : <Glyph name="send" size={17} />}
            </button>
          </div>
        </DsGlass>
      </div>
    </section>
  )
}
