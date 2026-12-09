import './Chat.css'
import { useCallback, useMemo, useRef, useState } from 'react'
import { useRouter } from 'one'
import type { VirtualListHandle } from 'one'
import * as UI from 'one/ui'
import { Markdown } from 'one/markdown'
import { useMutation } from 'convex/react'
import { optimisticallySendMessage, useUIMessages } from '@convex-dev/agent/react'
import type { UIMessage } from '@convex-dev/agent/react'
import { listMessagesRef, sendMessageRef, stopMessageRef } from '../lib/chat'
import { WorkDivider } from './WorkDivider'

/**
 * Chat screen — the sandboxer ChatView (vivek-yast/sandboxer
 * src/components/chat-view.tsx) rebuilt with One primitives instead of
 * the web-only stack around it there:
 *
 * | sandboxer (web)                    | here (web + native)            |
 * |------------------------------------|--------------------------------|
 * | AI Elements Conversation           | UI.VirtualList (followEnd)     |
 * | (use-stick-to-bottom, DOM scroll)  |                                |
 * | Streamdown markdown + plugins      | one/markdown Markdown          |
 * | PromptInput (1463 lines: hidden    | UI.TextArea + Send/Stop button |
 * | file input, FileReader, drag-drop, |                                |
 * | clipboard paste, screen capture)   |                                |
 * | lucide-react icons, Tailwind/shadcn| semantic HTML + inline styles  |
 * | classes, Radix tooltips/menus      | with sandboxer's oklch tokens  |
 *
 * The data layer is unchanged: `useUIMessages` over
 * `threads/index:listMessages` (stream: true) is plain React + Convex
 * queries, and the backend in packages/backend is sandboxer's backend
 * verbatim. What deliberately does not carry over in this first slice:
 * prompt-input attachments (picker/upload needs the native pickers —
 * see docs/chat-frontend.md) and the signed-out prompt queue (the
 * optional-auth gate in Shell already keeps signed-out users on the
 * sign-in screen when auth is enabled; a failed send when it is not
 * lands in the same retry banner sandboxer uses).
 */

// sandboxer design tokens (src/index.css), via light-dark() so one
// style object serves the light theme and the forced-black dark theme.
const tokens = {
  background: 'light-dark(oklch(1 0 0), oklch(0 0 0))',
  foreground: 'light-dark(oklch(0.145 0 0), oklch(0.985 0 0))',
  mutedForeground: 'light-dark(oklch(0.556 0 0), oklch(0.708 0 0))',
  secondary: 'light-dark(oklch(0.97 0 0), oklch(0.269 0 0))',
  border: 'light-dark(oklch(0.922 0 0), oklch(1 0 0 / 10%))',
  destructive: 'light-dark(oklch(0.577 0.245 27.325), oklch(0.704 0.191 22.216))',
} as const

function formatMessageTime(creationTime: number): string {
  return new Date(creationTime).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  })
}

type Row =
  | { kind: 'divider'; key: string; startedAt: number; finishedAt?: number }
  | { kind: 'message'; key: string; message: UIMessage }

const rowStyle = {
  width: '100%',
  maxWidth: 768,
  marginLeft: 'auto',
  marginRight: 'auto',
  boxSizing: 'border-box',
  paddingLeft: 16,
  paddingRight: 16,
  paddingTop: 14,
  paddingBottom: 14,
} satisfies One.CSSProperties

const userBubbleStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  width: 'fit-content',
  maxWidth: '100%',
  minWidth: 0,
  overflow: 'hidden',
  borderRadius: 12,
  padding: '12px 16px',
  fontSize: 14,
  lineHeight: '20px',
  color: tokens.foreground,
  backgroundColor: tokens.secondary,
} satisfies One.CSSProperties

const assistantTextStyle = {
  fontSize: 14,
  lineHeight: '22px',
  color: tokens.foreground,
} satisfies One.CSSProperties

const timeStyle = {
  fontSize: 12,
  lineHeight: '16px',
  color: tokens.mutedForeground,
} satisfies One.CSSProperties

const fileChipStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  maxWidth: '100%',
  borderRadius: 8,
  border: `1px solid ${tokens.border}`,
  backgroundColor: tokens.background,
  padding: '4px 8px',
  fontSize: 12,
  lineHeight: '16px',
  color: tokens.foreground,
} satisfies One.CSSProperties

function MessageRow({ message }: { message: UIMessage }) {
  const isUser = message.role === 'user'
  return (
    <div style={rowStyle}>
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          width: '100%',
          maxWidth: '95%',
          alignItems: isUser ? 'flex-end' : 'flex-start',
          alignSelf: isUser ? 'flex-end' : 'flex-start',
          marginLeft: isUser ? 'auto' : undefined,
        }}
      >
        {isUser ? (
          <div style={userBubbleStyle}>
            {message.text ? (
              <span style={{ whiteSpace: 'pre-wrap' }}>{message.text}</span>
            ) : null}
            {message.parts.flatMap((part, partIndex) => {
              if (part.type !== 'file') return []
              if (part.mediaType?.startsWith('image/') && part.url) {
                return [
                  <img
                    key={partIndex}
                    src={part.url}
                    alt={part.filename ?? 'attachment'}
                    style={{ maxHeight: 192, width: 'auto', borderRadius: 8 }}
                  />,
                ]
              }
              return [
                <a key={partIndex} href={part.url || undefined} style={fileChipStyle}>
                  <span
                    style={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {part.filename ?? 'File'}
                  </span>
                </a>,
              ]
            })}
          </div>
        ) : message.status === 'failed' && !message.text ? (
          <span style={assistantTextStyle}>Response stopped or failed.</span>
        ) : (
          <div style={{ ...assistantTextStyle, width: '100%', minWidth: 0 }}>
            <Markdown
              source={message.text}
              streaming={message.status === 'streaming'}
              className="chat-markdown"
            />
          </div>
        )}
        {/* Streamed rows carry a client-side timestamp that jumps when the
            saved row arrives — show the time only once generation settles. */}
        {message.status !== 'streaming' ? (
          <span style={timeStyle}>{formatMessageTime(message._creationTime)}</span>
        ) : null}
      </div>
    </div>
  )
}

function DividerRow({ row }: { row: Extract<Row, { kind: 'divider' }> }) {
  return (
    <div style={rowStyle}>
      <WorkDivider startedAt={row.startedAt} finishedAt={row.finishedAt} />
    </div>
  )
}

const composerBoxStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  borderRadius: 16,
  border: `1px solid ${tokens.border}`,
  backgroundColor: tokens.background,
  padding: 12,
} satisfies One.CSSProperties

const sendButtonStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  width: 36,
  height: 36,
  borderRadius: 999,
  border: 0,
  fontSize: 18,
  lineHeight: '20px',
  color: tokens.background,
  backgroundColor: tokens.foreground,
} satisfies One.CSSProperties

const stopButtonStyle = {
  ...sendButtonStyle,
  color: tokens.foreground,
  backgroundColor: tokens.secondary,
} satisfies One.CSSProperties

const bannerStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  borderRadius: 12,
  border: `1px solid ${tokens.border}`,
  padding: '10px 12px',
  fontSize: 14,
  lineHeight: '20px',
  color: tokens.mutedForeground,
  marginBottom: 12,
} satisfies One.CSSProperties

const smallButtonStyle = {
  flexShrink: 0,
  borderRadius: 8,
  border: `1px solid ${tokens.border}`,
  backgroundColor: tokens.background,
  color: tokens.foreground,
  padding: '6px 12px',
  fontSize: 14,
  fontWeight: 600,
  lineHeight: '20px',
} satisfies One.CSSProperties

export function Chat({ threadId }: { threadId?: string }) {
  const router = useRouter()
  const sendMessageBase = useMutation(sendMessageRef)
  // Existing threads get the library optimistic update (the user bubble
  // appears immediately); a brand-new thread cannot, as it doesn't exist
  // in the messages query yet — sendMessage returns its id and we
  // navigate straight to it.
  const sendMessage = threadId
    ? sendMessageBase.withOptimisticUpdate((store, args) => {
        if (args.threadId) {
          optimisticallySendMessage(listMessagesRef)(store, {
            threadId: args.threadId,
            prompt: args.prompt,
          })
        }
      })
    : sendMessageBase
  const stopMessage = useMutation(stopMessageRef)

  const {
    results,
    status: paginationStatus,
    loadMore,
  } = useUIMessages(listMessagesRef, threadId ? { threadId } : 'skip', {
    initialNumItems: 50,
    stream: true,
  })

  const messages = threadId ? results : []
  const isStreaming = messages.some((message) => message.status === 'streaming')
  const lastMessage = messages[messages.length - 1]
  // The agent saves a `pending` assistant row before the first delta, so
  // "last is user" alone would flip back to ready mid-generation (turning
  // Stop back into Submit). A trailing pending row counts as still
  // awaiting the reply.
  const isAwaitingReply =
    !!threadId &&
    !!lastMessage &&
    (lastMessage.role === 'user' || lastMessage.status === 'pending')
  const isBusy = isStreaming || isAwaitingReply
  const lastUserMessage = [...messages].reverse().find((message) => message.role === 'user')
  const showWorkDivider = isBusy && lastUserMessage !== undefined
  // The in-flight assistant response. Not necessarily trailing: a steering
  // message sent mid-generation lands after it in the list while its text
  // keeps streaming into this same message.
  const streamingAssistant = [...messages]
    .reverse()
    .find((message) => message.role === 'assistant' && message.status === 'streaming')

  // Freeze each finished turn's divider as "Worked for …" above its
  // response. The finish time is only observable client-side (the moment
  // the stream settles), so capture the streaming -> settled transition
  // via the render-adjustment pattern (setState during render, re-renders
  // before commit — no effect needed).
  const [streamingTurn, setStreamingTurn] = useState<{
    key: string
    startedAt: number
  } | null>(null)
  const [workedDividers, setWorkedDividers] = useState<
    Record<string, { startedAt: number; finishedAt: number }>
  >({})
  if (isStreaming && streamingAssistant && lastUserMessage) {
    if (streamingTurn?.key !== streamingAssistant.key) {
      setStreamingTurn({
        key: streamingAssistant.key,
        startedAt: lastUserMessage._creationTime,
      })
    }
  } else if (!isStreaming && streamingTurn) {
    setStreamingTurn(null)
    const finished = messages.find((message) => message.key === streamingTurn.key)
    if (
      finished?.role === 'assistant' &&
      finished.text &&
      !workedDividers[streamingTurn.key]
    ) {
      setWorkedDividers({
        ...workedDividers,
        [streamingTurn.key]: {
          startedAt: streamingTurn.startedAt,
          finishedAt: Date.now(),
        },
      })
    }
  }

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = []
    messages.forEach((message, index) => {
      // The working/worked divider sits above the assistant response it
      // belongs to — including while it streams in.
      const isActiveAssistant =
        showWorkDivider &&
        message.role === 'assistant' &&
        (streamingAssistant
          ? message.key === streamingAssistant.key
          : index === messages.length - 1)
      const worked =
        message.role === 'assistant' ? workedDividers[message.key] : undefined
      const divider: Row | null =
        isActiveAssistant && lastUserMessage
          ? {
              kind: 'divider',
              key: `divider:${message.key}`,
              startedAt: lastUserMessage._creationTime,
            }
          : worked
            ? {
                kind: 'divider',
                key: `divider:${message.key}`,
                startedAt: worked.startedAt,
                finishedAt: worked.finishedAt,
              }
            : null
      // Pending rows are placeholders for the working divider above —
      // rendering them shows empty bubbles.
      if (message.role === 'assistant' && message.status === 'pending' && !message.text) {
        if (divider) out.push(divider)
        return
      }
      if (divider) out.push(divider)
      out.push({ kind: 'message', key: message.key, message })
    })
    if (
      showWorkDivider &&
      !streamingAssistant &&
      lastMessage?.role === 'user' &&
      lastUserMessage
    ) {
      out.push({
        kind: 'divider',
        key: `divider:pending:${lastUserMessage.key}`,
        startedAt: lastUserMessage._creationTime,
      })
    }
    return out
  }, [
    messages,
    showWorkDivider,
    streamingAssistant,
    workedDividers,
    lastMessage,
    lastUserMessage,
  ])

  // A failed send keeps its text in a retry banner instead of losing it
  // (sandboxer keeps the attachment blobs too; text-only in this slice).
  const [failedSend, setFailedSend] = useState<{ prompt: string } | null>(null)
  const [draft, setDraft] = useState('')
  const [awayFromEnd, setAwayFromEnd] = useState(false)
  const listRef = useRef<VirtualListHandle>(null)

  const deliver = useCallback(
    async (prompt: string) => {
      if (threadId) {
        await sendMessage({ threadId, prompt })
      } else {
        const result = await sendMessage({ prompt })
        await router.push(`/threads/${result.threadId}`)
      }
    },
    [threadId, sendMessage, router],
  )

  async function handleSubmit() {
    const prompt = draft.trim()
    if (!prompt) return
    setDraft('')
    setFailedSend(null)
    try {
      await deliver(prompt)
    } catch {
      setFailedSend({ prompt })
    }
  }

  async function retryFailed() {
    if (!failedSend) return
    const send = failedSend
    setFailedSend(null)
    try {
      await deliver(send.prompt)
    } catch {
      setFailedSend(send)
    }
  }

  function handleStop() {
    if (!threadId || !lastUserMessage) return
    void stopMessage({ threadId, order: lastUserMessage.order })
  }

  const renderItem = useCallback(
    (row: Row) =>
      row.kind === 'divider' ? (
        <DividerRow key={row.key} row={row} />
      ) : (
        <MessageRow key={row.key} message={row.message} />
      ),
    [],
  )

  const isLoadingThread =
    !!threadId && paginationStatus === 'LoadingFirstPage' && messages.length === 0

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minHeight: 0,
        width: '100%',
      }}
    >
      {isLoadingThread ? (
        <div
          role="status"
          style={{
            display: 'flex',
            flex: 1,
            minHeight: 0,
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
          }}
        >
          <UI.Spinner size="large" aria-label="Loading conversation" />
          <span style={{ fontSize: 14, color: tokens.mutedForeground }}>
            Loading conversation…
          </span>
        </div>
      ) : messages.length === 0 ? (
        // New chat (or a thread with no saved messages yet): sandboxer's
        // ConversationEmptyState. Rendered directly rather than via
        // VirtualList's `empty` slot so the first-run screen does not
        // depend on list virtualization mounting.
        <div
          style={{
            display: 'flex',
            flex: 1,
            minHeight: 0,
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 4,
            padding: 32,
            textAlign: 'center',
          }}
        >
          <h1
            style={{
              margin: 0,
              fontSize: 14,
              fontWeight: 600,
              lineHeight: '20px',
              color: tokens.foreground,
            }}
          >
            Disposabl
          </h1>
          <div
            style={{
              fontSize: 14,
              lineHeight: '20px',
              color: tokens.mutedForeground,
            }}
          >
            Send a message to start a new chat
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flex: 1, minHeight: 0, position: 'relative' }}>
          <UI.VirtualList
            ref={listRef}
            items={rows}
            itemKey={(row) => row.key}
            renderItem={renderItem}
            estimatedRowHeight={72}
            followEnd
            overscan={6}
            style={{ flex: 1 }}
            onScroll={(event) => setAwayFromEnd(!event.followingEnd)}
            header={
              paginationStatus === 'CanLoadMore' || paginationStatus === 'LoadingMore' ? (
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
                    style={smallButtonStyle}
                    disabled={paginationStatus === 'LoadingMore'}
                    onClick={() => loadMore(50)}
                  >
                    {paginationStatus === 'LoadingMore'
                      ? 'Loading…'
                      : 'Load earlier messages'}
                  </button>
                </div>
              ) : null
            }
          />
          {awayFromEnd && rows.length > 0 ? (
            <button
              type="button"
              aria-label="Scroll to bottom"
              style={{
                position: 'absolute',
                bottom: 16,
                left: '50%',
                transform: 'translateX(-50%)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 36,
                height: 36,
                borderRadius: 999,
                border: `1px solid ${tokens.border}`,
                backgroundColor: tokens.background,
                color: tokens.foreground,
                fontSize: 16,
                lineHeight: '20px',
                boxShadow: '0 2px 8px rgba(0, 0, 0, 0.12)',
              }}
              onClick={() => void listRef.current?.scrollToEnd({ animated: true })}
            >
              ↓
            </button>
          ) : null}
        </div>
      )}

      <div
        style={{
          width: '100%',
          maxWidth: 768,
          marginLeft: 'auto',
          marginRight: 'auto',
          boxSizing: 'border-box',
          flexShrink: 0,
          padding: 16,
          paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))',
        }}
      >
        {failedSend ? (
          <div role="alert" style={bannerStyle}>
            <span style={{ minWidth: 0 }}>
              Message failed to send:{' '}
              <span style={{ color: tokens.foreground }}>{failedSend.prompt}</span>
            </span>
            <button
              type="button"
              style={smallButtonStyle}
              onClick={() => void retryFailed()}
            >
              Retry
            </button>
          </div>
        ) : null}
        <div style={composerBoxStyle}>
          <UI.TextArea
            value={draft}
            onValueChange={(next) => setDraft(next)}
            placeholder="Message Disposabl…"
            aria-label="Message Disposabl"
            enterKeyHint="send"
            rows={2}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              border: 0,
              backgroundColor: 'transparent',
              color: tokens.foreground,
              fontSize: 15,
              lineHeight: '22px',
              fontFamily: 'inherit',
              padding: 0,
            }}
            onKeyDown={(event) => {
              // Enter sends (and steers a running generation — the
              // composer stays enabled while streaming); Shift+Enter
              // inserts a newline.
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                void handleSubmit()
              }
            }}
          />
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
            }}
          >
            {isBusy ? (
              <button
                type="button"
                aria-label="Stop"
                style={stopButtonStyle}
                onClick={handleStop}
              >
                ■
              </button>
            ) : (
              <button
                type="button"
                aria-label="Send"
                style={{
                  ...sendButtonStyle,
                  opacity: draft.trim() ? 1 : 0.35,
                }}
                disabled={!draft.trim()}
                onClick={() => void handleSubmit()}
              >
                ↑
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
