// AppChatView, ported from Exact's workspace AppChatView
// (apps/apps/workspace.contract) with hardcoded English copy. UI over
// local state only: the backend agent functions do not exist yet and no
// ConvexProvider is mounted, so there are NO fake assistant replies —
// sending appends the user message, shows the working divider, and waits
// (Stop clears it). Wiring points are marked `// WIRING:` below; each is a
// one-line swap to the refs in lib/chat.ts when the backend lands:
//
// - send:    sendChatRef action -> ChatSendReply
//            (billing -> onBillingIntercept(kind) + restore draft,
//             ok -> streamed assistant messages via getWorkspaceRef)
// - load:    getWorkspaceRef query subscription for thread/app history
// - earlier: loadOlderRef (getWorkspaceRef with cursor) prepends a page
// - attach:  upload attachment URIs, pass storage ids as uploadIds
//
// Long-press/context menus on messages are deferred to a later slice.

import { useEffect, useRef, useState } from 'react'
import { One } from 'one'
import type { VirtualListHandle } from 'one'
import * as UI from 'one/ui'
import {
  formatClockTime,
  isSendable,
  MAX_DRAFT_CHARS,
  type ChatMedia,
  type ChatMessage,
} from '../../lib/chat'
import { pulse } from '../../lib/prefsStorage'
import { CONTENT_WIDTHS, ld, TOKENS } from '../../lib/tokens'
import { DevicesOpenBar } from './DevicesOpenBar'
import { MessageMarkdown } from './MessageMarkdown'
import { WorkDivider } from './WorkDivider'

const IS_ANDROID = process.env.ONE_PLATFORM === 'android'

const MAX_ATTACHMENTS = 10

interface Attachment {
  name: string
  uri: string
  mediaType?: string
}

interface SpeechSessionHandle {
  stop: () => void
  abort: () => void
}

type VoiceStatus = 'idle' | 'listening' | 'denied' | 'error'

// --- Styles -----------------------------------------------------------------

const rootStyle = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
  width: '100%',
  backgroundColor: TOKENS.workspaceGround,
  color: TOKENS.ink,
} satisfies One.CSSProperties

const columnStyle = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
  width: '100%',
  maxWidth: CONTENT_WIDTHS.chat,
  marginLeft: 'auto',
  marginRight: 'auto',
} satisfies One.CSSProperties

const listHolderStyle = {
  position: 'relative',
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
} satisfies One.CSSProperties

const emptyStateStyle = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  flex: 1,
  minHeight: 0,
  paddingLeft: 24,
  paddingRight: 24,
  paddingTop: 48,
  paddingBottom: 48,
  textAlign: 'center',
} satisfies One.CSSProperties

const emptyTitleStyle = {
  fontSize: 28,
  fontWeight: 650,
  lineHeight: '36px',
  margin: 0,
} satisfies One.CSSProperties

const emptySubtitleStyle = {
  color: TOKENS.muted,
  fontSize: 15,
  lineHeight: '22px',
  marginTop: 8,
  marginBottom: 0,
} satisfies One.CSSProperties

const rowOuterStyle = {
  display: 'flex',
  flexDirection: 'column',
  width: '100%',
  boxSizing: 'border-box',
  paddingLeft: 16,
  paddingRight: 16,
  paddingTop: 6,
  paddingBottom: 6,
} satisfies One.CSSProperties

const userRowOuterStyle = {
  ...rowOuterStyle,
  alignItems: 'flex-end',
} satisfies One.CSSProperties

const userBubbleColumnStyle = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-end',
  maxWidth: '75%',
} satisfies One.CSSProperties

const userBubbleStyle = {
  borderRadius: 18,
  paddingLeft: 14,
  paddingRight: 14,
  paddingTop: 10,
  paddingBottom: 10,
  color: TOKENS.ink,
  fontSize: 15,
  lineHeight: '22px',
  whiteSpace: 'pre-wrap',
  ...(IS_ANDROID
    ? { backgroundColor: ld('#e7ebf4', '#1e222b') }
    : {
        backgroundColor: TOKENS.surfaceSubtle,
        border: `1px solid ${TOKENS.line}`,
      }),
} satisfies One.CSSProperties

const mediaRowStyle = {
  display: 'flex',
  flexDirection: 'row',
  flexWrap: 'wrap',
  gap: 8,
  marginBottom: 6,
} satisfies One.CSSProperties

const mediaThumbStyle = {
  width: 160,
  maxWidth: '100%',
  height: 'auto',
  borderRadius: 12,
  display: 'block',
} satisfies One.CSSProperties

const mediaChipStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  borderRadius: 999,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surfaceSubtle,
  color: TOKENS.ink,
  fontSize: 12,
  fontWeight: 600,
  lineHeight: '16px',
  paddingLeft: 10,
  paddingRight: 10,
  paddingTop: 4,
  paddingBottom: 4,
} satisfies One.CSSProperties

const metaRowStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: 8,
  marginTop: 4,
} satisfies One.CSSProperties

const timeStyle = {
  color: TOKENS.muted,
  fontSize: 12,
  lineHeight: '16px',
} satisfies One.CSSProperties

const copyButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  minHeight: 28,
  paddingLeft: 8,
  paddingRight: 8,
  paddingTop: 2,
  paddingBottom: 2,
  border: 0,
  borderRadius: 999,
  backgroundColor: 'transparent',
  color: TOKENS.muted,
  fontFamily: 'inherit',
  fontSize: 12,
  fontWeight: 600,
  lineHeight: '16px',
  cursor: 'pointer',
} satisfies One.CSSProperties

const loadEarlierButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  minHeight: 36,
  paddingLeft: 14,
  paddingRight: 14,
  paddingTop: 6,
  paddingBottom: 6,
  borderRadius: 999,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
  fontFamily: 'inherit',
  fontSize: 13,
  fontWeight: 600,
  lineHeight: '18px',
  cursor: 'pointer',
} satisfies One.CSSProperties

const footerRowStyle = {
  display: 'flex',
  flexDirection: 'row',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 12,
  paddingLeft: 16,
  paddingRight: 16,
  paddingTop: 8,
  paddingBottom: 2,
} satisfies One.CSSProperties

const jumpButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 40,
  height: 40,
  flexShrink: 0,
  borderRadius: 999,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
  fontFamily: 'inherit',
  fontSize: 16,
  fontWeight: 700,
  lineHeight: '20px',
  cursor: 'pointer',
} satisfies One.CSSProperties

const composerBlockStyle = {
  flexShrink: 0,
  paddingLeft: 16,
  paddingRight: 16,
  paddingTop: 8,
  paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))',
} satisfies One.CSSProperties

const composerSurfaceStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  // Fixed at 24 (Exact expands 28 -> 22 with multiline); fixed radius
  // avoids composer height jank while typing. Deviation noted in S6 report.
  borderRadius: 24,
  padding: 12,
  ...(IS_ANDROID
    ? { backgroundColor: TOKENS.androidSolid }
    : {
        backgroundColor: TOKENS.surface,
        border: `1px solid ${TOKENS.line}`,
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.08)',
      }),
} satisfies One.CSSProperties

const attachmentsRowStyle = {
  display: 'flex',
  flexDirection: 'row',
  flexWrap: 'wrap',
  gap: 8,
} satisfies One.CSSProperties

const attachmentChipStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  borderRadius: 999,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surfaceSubtle,
  paddingTop: 4,
  paddingBottom: 4,
  paddingLeft: 6,
  paddingRight: 6,
} satisfies One.CSSProperties

const attachmentThumbStyle = {
  width: 56,
  height: 56,
  borderRadius: 8,
  objectFit: 'cover',
  display: 'block',
} satisfies One.CSSProperties

const attachmentNameStyle = {
  color: TOKENS.ink,
  fontSize: 13,
  lineHeight: '18px',
  maxWidth: 160,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
} satisfies One.CSSProperties

const attachmentRemoveStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 28,
  height: 28,
  flexShrink: 0,
  borderRadius: 999,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
  fontFamily: 'inherit',
  fontSize: 13,
  fontWeight: 700,
  lineHeight: '16px',
  cursor: 'pointer',
} satisfies One.CSSProperties

const textAreaStyle = {
  width: '100%',
  boxSizing: 'border-box',
  border: 0,
  backgroundColor: 'transparent',
  color: TOKENS.ink,
  fontSize: 15,
  lineHeight: '22px',
  fontFamily: 'inherit',
  padding: 0,
} satisfies One.CSSProperties

const controlsRowStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: 8,
} satisfies One.CSSProperties

const attachButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  minHeight: 40,
  paddingLeft: 14,
  paddingRight: 14,
  paddingTop: 8,
  paddingBottom: 8,
  borderRadius: 999,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surfaceSubtle,
  color: TOKENS.ink,
  fontFamily: 'inherit',
  fontSize: 14,
  fontWeight: 600,
  lineHeight: '20px',
  cursor: 'pointer',
} satisfies One.CSSProperties

const micButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  minHeight: 40,
  paddingLeft: 14,
  paddingRight: 14,
  paddingTop: 8,
  paddingBottom: 8,
  borderRadius: 999,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
  fontFamily: 'inherit',
  fontSize: 14,
  fontWeight: 600,
  lineHeight: '20px',
  cursor: 'pointer',
} satisfies One.CSSProperties

function sendButtonStyle(enabled: boolean): One.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 40,
    marginLeft: 'auto',
    paddingLeft: 18,
    paddingRight: 18,
    paddingTop: 8,
    paddingBottom: 8,
    borderRadius: 999,
    border: 0,
    backgroundColor: enabled ? TOKENS.primaryCtaBg : TOKENS.lineSubtle,
    color: enabled ? TOKENS.primaryCtaText : TOKENS.muted,
    fontFamily: 'inherit',
    fontSize: 14,
    fontWeight: 700,
    lineHeight: '20px',
    cursor: enabled ? 'pointer' : 'default',
  }
}

const stopButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 40,
  marginLeft: 'auto',
  paddingLeft: 18,
  paddingRight: 18,
  paddingTop: 8,
  paddingBottom: 8,
  borderRadius: 999,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.dangerBg,
  color: TOKENS.dangerText,
  fontFamily: 'inherit',
  fontSize: 14,
  fontWeight: 700,
  lineHeight: '20px',
  cursor: 'pointer',
} satisfies One.CSSProperties

const alertLineStyle = {
  color: TOKENS.dangerText,
  fontSize: 13,
  lineHeight: '19px',
  marginTop: 0,
  marginBottom: 6,
  marginLeft: 4,
  marginRight: 4,
} satisfies One.CSSProperties

const voiceRowStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: 8,
  marginLeft: 4,
  marginRight: 4,
  marginBottom: 6,
} satisfies One.CSSProperties

const voiceDotStyle = {
  width: 8,
  height: 8,
  flexShrink: 0,
  borderRadius: 999,
  backgroundColor: TOKENS.coral,
} satisfies One.CSSProperties

const voiceTextStyle = {
  color: TOKENS.muted,
  fontSize: 13,
  lineHeight: '19px',
} satisfies One.CSSProperties

// --- Row components ---------------------------------------------------------

function CopyMessageButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    return () => {
      if (timer.current !== undefined) clearTimeout(timer.current)
    }
  }, [])

  async function copy() {
    try {
      await One.Clipboard.setString(text)
    } catch {
      pulse('error')
      return
    }
    pulse('success')
    setCopied(true)
    if (timer.current !== undefined) clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), 2000)
  }

  return (
    <button
      type="button"
      aria-label="Copy message"
      style={copyButtonStyle}
      onClick={() => void copy()}
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

function MessageMeta({ message }: { message: ChatMessage }) {
  return (
    <div style={metaRowStyle}>
      {message.status === 'sending' ? (
        <span style={timeStyle}>Sending…</span>
      ) : null}
      <span style={timeStyle}>{formatClockTime(message.createdAt)}</span>
      <CopyMessageButton text={message.text} />
    </div>
  )
}

function MediaList({
  media,
  alignEnd = false,
}: {
  media: ChatMedia[]
  alignEnd?: boolean
}) {
  if (media.length === 0) return null
  return (
    <div
      style={{
        ...mediaRowStyle,
        justifyContent: alignEnd ? 'flex-end' : 'flex-start',
        width: '100%',
        boxSizing: 'border-box',
      }}
    >
      {media.map((item, i) =>
        item.kind === 'image' && item.uri ? (
          <img
            key={`${item.label}-${i}`}
            src={item.uri}
            alt={item.label}
            style={mediaThumbStyle}
          />
        ) : (
          <span key={`${item.label}-${i}`} style={mediaChipStyle}>
            {item.label}
          </span>
        ),
      )}
    </div>
  )
}

function MessageRow({ message }: { message: ChatMessage }) {
  if (message.role === 'user') {
    return (
      <div style={userRowOuterStyle}>
        <div style={userBubbleColumnStyle}>
          {message.media ? <MediaList media={message.media} alignEnd /> : null}
          {message.text !== '' ? <div style={userBubbleStyle}>{message.text}</div> : null}
          <MessageMeta message={message} />
        </div>
      </div>
    )
  }
  return (
    <div style={rowOuterStyle}>
      {message.media ? <MediaList media={message.media} /> : null}
      <MessageMarkdown source={message.text} streaming={message.status === 'working'} />
      <MessageMeta message={message} />
    </div>
  )
}

// --- ChatView ---------------------------------------------------------------

export interface ChatViewProps {
  mode: 'new' | 'thread' | 'app'
  threadId?: string
  slug?: string
  initialMessages?: ChatMessage[]
  devicesCount?: number
  onOpenDevices?: () => void
  onBillingIntercept?: (kind: 'prompt' | 'topup') => void
}

export function ChatView({
  mode,
  threadId,
  slug,
  initialMessages,
  devicesCount,
  onOpenDevices,
  onBillingIntercept,
}: ChatViewProps) {
  // WIRING: initialMessages is the local-state seed; the backend slice
  // replaces this useState with a getWorkspaceRef subscription.
  const [messages, setMessages] = useState<ChatMessage[]>(() => initialMessages ?? [])
  const [draft, setDraft] = useState('')
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [busy, setBusy] = useState(false)
  const [workStartedAt, setWorkStartedAt] = useState(0)
  const [sendError, setSendError] = useState<string | null>(null)
  const [attachmentsError, setAttachmentsError] = useState('')
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus>('idle')
  const [picking, setPicking] = useState(false)
  const [awayFromEnd, setAwayFromEnd] = useState(false)

  const listRef = useRef<VirtualListHandle>(null)
  const messageIdRef = useRef(0)
  const speechSession = useRef<SpeechSessionHandle | undefined>(undefined)
  const dictationBase = useRef('')

  const [voiceAvailable] = useState<boolean>(() => {
    try {
      return One.Speech.isAvailable()
    } catch {
      return false
    }
  })

  useEffect(() => {
    return () => {
      try {
        speechSession.current?.abort()
      } catch {
        // Session already gone — nothing to clean up.
      }
    }
  }, [])

  const emptyTitle =
    mode === 'new' ? 'What do you want to build?' : mode === 'app' ? (slug ?? 'App chat') : 'Chat'
  const emptySubtitle =
    mode === 'new'
      ? 'Describe an app, game, or agent to get started.'
      : mode === 'app'
        ? slug
          ? `Chat with ${slug} to keep building it.`
          : 'Chat will appear here.'
        : 'Messages will appear here.'

  function handleSend() {
    const text = draft.trim()
    if (!isSendable(draft, busy)) return

    const media: ChatMedia[] = attachments.map((a) => ({
      kind: a.mediaType?.startsWith('image/')
        ? 'image'
        : a.mediaType?.startsWith('video/')
          ? 'video'
          : 'file',
      label: a.name,
      uri: a.uri,
    }))

    messageIdRef.current += 1
    const message: ChatMessage = {
      id: `local-${messageIdRef.current}`,
      role: 'user',
      text,
      createdAt: Date.now(),
      ...(media.length > 0 ? { media } : {}),
      status: 'sending',
    }

    setMessages((current) => [...current, message])
    setDraft('')
    setAttachments([])
    setSendError(null)
    setBusy(true)
    setWorkStartedAt(Date.now())
    pulse('impact-light')

    // WIRING: replace this stub with sendChatRef (lib/chat.ts):
    //   const reply = await sendChatRef({ slug, threadId, prompt: text, uploadIds })
    //   if (!reply.ok && reply.billing) { onBillingIntercept?.(reply.billing); restore draft; return }
    //   if (!reply.ok) { setSendError(reply.error ?? 'Could not send.'); return }
    //   setThreadId(reply.threadId) — then stream the assistant reply via
    //   getWorkspaceRef. Until then: NO fake reply; Stop clears busy.
  }

  function handleStop() {
    try {
      speechSession.current?.abort()
    } catch {
      // Session already gone.
    }
    speechSession.current = undefined
    setVoiceStatus('idle')
    setBusy(false)
    setMessages((current) => {
      const next = [...current]
      for (let i = next.length - 1; i >= 0; i--) {
        const msg = next[i]
        if (msg && msg.role === 'user') {
          next[i] = { ...msg, status: 'sent' }
          break
        }
      }
      return next
    })
    pulse('selection')
  }

  function handleLoadEarlier() {
    pulse('selection')
    // WIRING: loadOlderRef (getWorkspaceRef with cursor) -> prepend page:
    //   const page = await loadOlderRef({ slug, threadId, cursor })
    //   setMessages((current) => [...(page.messages ?? []), ...current])
  }

  async function pickAttachments() {
    if (picking) return
    setPicking(true)
    setAttachmentsError('')
    try {
      const picked = await One.DocumentPicker.getDocument({ multiple: true })
      if (picked.canceled || !picked.assets) return
      const room = Math.max(0, MAX_ATTACHMENTS - attachments.length)
      const slice = picked.assets.slice(0, room)
      if (picked.assets.length > room) {
        setAttachmentsError(`You can attach up to ${MAX_ATTACHMENTS} files.`)
      }
      setAttachments([
        ...attachments,
        ...slice.map((a) => ({
          name: a.name ?? 'Attachment',
          uri: a.uri,
          ...(a.mimeType ? { mediaType: a.mimeType } : {}),
        })),
      ])
      pulse('selection')
    } catch {
      setAttachmentsError('Could not open the file picker.')
    } finally {
      setPicking(false)
    }
  }

  async function toggleDictation() {
    if (voiceStatus === 'listening') {
      try {
        speechSession.current?.stop()
      } catch {
        // Session already ended.
      }
      setVoiceStatus('idle')
      return
    }

    setVoiceStatus('idle')
    try {
      if (!One.Speech.isAvailable()) {
        setVoiceStatus('error')
        return
      }
      const permission = await One.Speech.requestPermissions()
      if (!permission.granted) {
        setVoiceStatus('denied')
        pulse('error')
        return
      }
    } catch {
      setVoiceStatus('error')
      pulse('error')
      return
    }

    dictationBase.current = draft
    try {
      speechSession.current = One.Speech.start({ lang: 'en-US' }, (event) => {
        if (event.type === 'transcript' || event.type === 'end') {
          const base = dictationBase.current
          const separator = base !== '' && !base.endsWith(' ') ? ' ' : ''
          setDraft(`${base}${separator}${event.transcript}`)
          if (event.type === 'end') {
            speechSession.current = undefined
            setVoiceStatus('idle')
          }
        } else if (event.type === 'error') {
          speechSession.current = undefined
          setVoiceStatus('error')
          pulse('error')
        }
      })
      setVoiceStatus('listening')
      pulse('selection')
    } catch {
      setVoiceStatus('error')
      pulse('error')
    }
  }

  const showFooterRow =
    (devicesCount ?? 0) > 0 || (awayFromEnd && messages.length > 0)

  return (
    <div style={rootStyle}>
      <div style={columnStyle}>
        {messages.length === 0 ? (
          <div style={emptyStateStyle}>
            <h1 style={emptyTitleStyle}>{emptyTitle}</h1>
            <p style={emptySubtitleStyle}>{emptySubtitle}</p>
          </div>
        ) : (
          <div style={listHolderStyle}>
            <UI.VirtualList
              ref={listRef}
              items={messages}
              itemKey={(message) => message.id}
              renderItem={(message) => <MessageRow message={message} />}
              estimatedRowHeight={72}
              followEnd
              overscan={6}
              keyboardDismissMode="interactive"
              style={{ flex: 1 }}
              onScroll={(event) => setAwayFromEnd(!event.followingEnd)}
              header={
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'center',
                    paddingTop: 8,
                    paddingBottom: 4,
                  }}
                >
                  <button
                    type="button"
                    style={loadEarlierButtonStyle}
                    onClick={handleLoadEarlier}
                  >
                    Load earlier
                  </button>
                </div>
              }
            />
            {busy ? <WorkDivider startedAt={workStartedAt} /> : null}
          </div>
        )}

        {showFooterRow ? (
          <div style={footerRowStyle}>
            <DevicesOpenBar count={devicesCount} onOpen={onOpenDevices} />
            {awayFromEnd && messages.length > 0 ? (
              <button
                type="button"
                aria-label="Jump to latest"
                style={jumpButtonStyle}
                onClick={() => {
                  pulse('selection')
                  void listRef.current?.scrollToEnd({ animated: true })
                }}
              >
                ↓
              </button>
            ) : null}
          </div>
        ) : null}

        <div style={composerBlockStyle}>
          {attachmentsError !== '' ? (
            <p role="alert" style={alertLineStyle}>
              {attachmentsError}
            </p>
          ) : null}
          {sendError !== null ? (
            <p role="alert" style={alertLineStyle}>
              {sendError}
            </p>
          ) : null}
          {voiceStatus === 'listening' ? (
            <div style={voiceRowStyle}>
              <span aria-hidden="true" style={voiceDotStyle} />
              <span style={voiceTextStyle}>Listening…</span>
            </div>
          ) : voiceStatus === 'denied' ? (
            <p role="alert" style={alertLineStyle}>
              Microphone access was denied.
            </p>
          ) : voiceStatus === 'error' ? (
            <p role="alert" style={alertLineStyle}>
              Dictation is not available.
            </p>
          ) : null}

          <div style={composerSurfaceStyle}>
            {attachments.length > 0 ? (
              <div style={attachmentsRowStyle}>
                {attachments.map((attachment, i) => (
                  <div key={`${attachment.name}-${i}`} style={attachmentChipStyle}>
                    {attachment.mediaType?.startsWith('image/') ? (
                      <img
                        src={attachment.uri}
                        alt=""
                        style={attachmentThumbStyle}
                      />
                    ) : null}
                    <span style={attachmentNameStyle}>{attachment.name}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${attachment.name}`}
                      style={attachmentRemoveStyle}
                      onClick={() =>
                        setAttachments((current) =>
                          current.filter((_, j) => j !== i),
                        )
                      }
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            <UI.TextArea
              value={draft}
              onValueChange={(next) => setDraft(next)}
              placeholder={mode === 'new' ? 'Describe what you want to build…' : 'Message Disposabl'}
              aria-label={
                mode === 'new' ? 'Describe what you want to build' : 'Message Disposabl'
              }
              enterKeyHint="send"
              rows={2}
              style={textAreaStyle}
              onKeyDown={(event) => {
                // Enter sends; Shift+Enter inserts a newline.
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  handleSend()
                }
              }}
            />

            <div style={controlsRowStyle}>
              <button
                type="button"
                aria-label="Attach files"
                style={{ ...attachButtonStyle, opacity: picking ? 0.5 : 1 }}
                disabled={picking}
                onClick={() => void pickAttachments()}
              >
                Attach
              </button>
              {voiceAvailable ? (
                <button
                  type="button"
                  aria-label={voiceStatus === 'listening' ? 'Stop dictation' : 'Dictate message'}
                  style={micButtonStyle}
                  onClick={() => void toggleDictation()}
                >
                  {voiceStatus === 'listening' ? 'Stop' : 'Mic'}
                </button>
              ) : null}
              {busy ? (
                <button type="button" aria-label="Stop" style={stopButtonStyle} onClick={handleStop}>
                  Stop
                </button>
              ) : (
                <button
                  type="button"
                  aria-label="Send"
                  style={sendButtonStyle(isSendable(draft, busy))}
                  disabled={!isSendable(draft, busy)}
                  onClick={handleSend}
                >
                  Send
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
