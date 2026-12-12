import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, One, useRouter, useSearchParams } from 'one'
import type { VirtualListHandle } from 'one'
import * as UI from 'one/ui'
import { useAction, useMutation, useConvexAuth } from 'convex/react'
import { optimisticallySendMessage, useUIMessages } from '@convex-dev/agent/react'
import type { UIMessage } from '@convex-dev/agent/react'
import {
  generateUploadUrlRef,
  listMessagesRef,
  registerUploadRef,
  sendMessageRef,
  stopMessageRef,
} from '../lib/chat'
import {
  type PendingAttachment,
  isSupportedAttachment,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_SIZE_BYTES,
  SUPPORTED_ATTACHMENT_TYPES,
  UNSUPPORTED_ATTACHMENT_MESSAGE,
} from '../lib/attachments'
import { WorkDivider } from './WorkDivider'
import { MessageMarkdown } from './MessageMarkdown'

import AuthScreen from './AuthScreen'
import { useDictation, joinSpeech } from '../hooks/useDictation'
import { examples } from '../lib/examples'
import { platforms, platformNames, type Platform } from '../lib/projects'
import { PlatformChoices } from './Platforms'
import { Examples } from './Examples'
import { Icon } from './Icon'

const tokens = {
  background: 'var(--surface)',
  foreground: 'var(--ink)',
  mutedForeground: 'var(--muted)',
  secondary: 'var(--soft)',
  border: 'var(--line)',
  destructive: 'var(--danger)',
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

const attachmentChipStyle = {
  position: 'relative',
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  maxWidth: 208,
  borderRadius: 8,
  border: `1px solid ${tokens.border}`,
  backgroundColor: tokens.secondary,
  padding: '4px 8px 4px 6px',
  fontSize: 12,
  lineHeight: '16px',
  color: tokens.foreground,
} satisfies One.CSSProperties

const attachmentRemoveStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  width: 44,
  height: 44,
  borderRadius: 999,
  border: `1px solid ${tokens.border}`,
  backgroundColor: tokens.background,
  color: tokens.foreground,
  fontSize: 10,
  lineHeight: '12px',
  padding: 0,
} satisfies One.CSSProperties

/** Chips for files picked in the composer (image thumbnails for images). */
function AttachmentChips({
  attachments,
  onRemove,
}: {
  attachments: PendingAttachment[]
  onRemove: (id: string) => void
}) {
  if (attachments.length === 0) return null
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      {attachments.map((file) => (
        <div key={file.id} style={attachmentChipStyle}>
          {file.mediaType?.startsWith('image/') ? (
            <img
              src={file.uri}
              alt=""
              style={{ width: 32, height: 32, borderRadius: 6, objectFit: 'cover' }}
            />
          ) : null}
          <span
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {file.filename}
          </span>
          <button
            type="button"
            aria-label={`Remove ${file.filename}`}
            style={attachmentRemoveStyle}
            onClick={() => onRemove(file.id)}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      ))}
    </div>
  )
}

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
            {message.text ? <span style={{ whiteSpace: 'pre-wrap' }}>{message.text}</span> : null}
            {message.parts.flatMap((part, partIndex) => {
              if (part.type !== 'file') return []
              if (part.mediaType?.startsWith('image/') && part.url) {
                return [
                  <img
                    key={partIndex}
                    src={part.url}
                    alt={part.filename ?? 'attachment'}
                    style={{ maxHeight: 192, maxWidth: '100%', width: 'auto', borderRadius: 8 }}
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
            <MessageMarkdown source={message.text} streaming={message.status === 'streaming'} />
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

const sendButtonStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  width: 44,
  height: 44,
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

export function Chat({
  threadId,
  app,
  direct,
}: {
  threadId?: string
  app?: { _id: string; name: string }
  direct?: boolean
}) {
  const { isAuthenticated, isLoading } = useConvexAuth()
  const [needsSignIn, setNeedsSignIn] = useState(false)
  const home = !threadId && !app && !direct
  const appId = app?._id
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
    ((lastMessage.role === 'user' && lastMessage.status !== 'failed') ||
      lastMessage.status === 'pending')
  const isBusy = isStreaming || isAwaitingReply
  const lastUserMessage = [...messages].reverse().find((message) => message.role === 'user')
  const showWorkDivider = isBusy && lastUserMessage !== undefined
  // The in-flight assistant response. Not necessarily trailing: a message
  // sent mid-generation lands after it in the list while its text keeps
  // streaming into this same message.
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
    if (finished?.role === 'assistant' && finished.text && !workedDividers[streamingTurn.key]) {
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
      const worked = message.role === 'assistant' ? workedDividers[message.key] : undefined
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
    if (showWorkDivider && !streamingAssistant && lastMessage?.role === 'user' && lastUserMessage) {
      out.push({
        kind: 'divider',
        key: `divider:pending:${lastUserMessage.key}`,
        startedAt: lastUserMessage._creationTime,
      })
    }
    return out
  }, [messages, showWorkDivider, streamingAssistant, workedDividers, lastMessage, lastUserMessage])

  const [failedSend, setFailedSend] = useState(false)
  const params = useSearchParams()
  const example = home && examples.find((item) => item.id === params.get('idea'))
  const [draft, setDraft] = useState(example ? example.prompt : '')
  const [targets, setTargets] = useState<Platform[]>(platforms)
  const targetLabel =
    targets.length === platforms.length
      ? 'All platforms'
      : targets.length === 1
        ? 'Web'
        : targets.length + ' platforms'
  const [selecting, setSelecting] = useState(false)
  const [sending, setSending] = useState(false)
  const voice = useDictation(setDraft)
  const [attachments, setAttachments] = useState<PendingAttachment[]>([])
  const [choosing, setChoosing] = useState(false)
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const attachmentIdRef = useRef(0)
  const [awayFromEnd, setAwayFromEnd] = useState(false)
  const listRef = useRef<VirtualListHandle>(null)

  const generateUploadUrl = useMutation(generateUploadUrlRef)
  const registerUpload = useAction(registerUploadRef)

  async function pickAttachments(photos = false) {
    if (picking) return
    setChoosing(false)
    setAttachmentError(null)
    setPicking(true)
    try {
      const picked = photos
        ? await One.ImagePicker.launchLibrary({
            mediaTypes: 'images',
            selectionLimit: MAX_ATTACHMENTS - attachments.length,
          })
        : await One.DocumentPicker.getDocument({
            type: [...SUPPORTED_ATTACHMENT_TYPES],
            multiple: true,
          })
      if (picked.canceled) return
      const unsupported: string[] = []
      const oversized: string[] = []
      const accepted: PendingAttachment[] = []
      for (const value of picked.assets) {
        const asset =
          'name' in value
            ? value
            : {
                name: value.fileName ?? 'Photo.jpg',
                mimeType: value.mimeType ?? 'image/jpeg',
                size: value.fileSize,
                uri: value.uri,
              }
        if (!isSupportedAttachment(asset.mimeType, asset.name)) {
          unsupported.push(asset.name)
          continue
        }
        if (asset.size !== undefined && asset.size > MAX_ATTACHMENT_SIZE_BYTES) {
          oversized.push(asset.name)
          continue
        }
        attachmentIdRef.current += 1
        accepted.push({
          id: `att-${attachmentIdRef.current}`,
          filename: asset.name,
          mediaType: asset.mimeType,
          uri: asset.uri,
          size: asset.size,
        })
      }
      if (unsupported.length > 0) {
        setAttachmentError(`${UNSUPPORTED_ATTACHMENT_MESSAGE} Removed: ${unsupported.join(', ')}.`)
      } else if (oversized.length > 0) {
        setAttachmentError(`Files must be 20MB or smaller. Removed: ${oversized.join(', ')}.`)
      }
      const room = Math.max(0, MAX_ATTACHMENTS - attachments.length)
      if (accepted.length > room && unsupported.length === 0 && oversized.length === 0) {
        setAttachmentError(`You can attach up to ${MAX_ATTACHMENTS} files.`)
      }
      setAttachments([...attachments, ...accepted.slice(0, room)])
    } catch (err) {
      setAttachmentError(err instanceof Error ? err.message : 'Could not open the file picker.')
    } finally {
      setPicking(false)
    }
  }

  const deliver = useCallback(
    async (prompt: string, files: PendingAttachment[]) => {
      // Upload attachments via the agent component's file storage
      // first (POST bytes to a storage URL, then registerUpload
      // stores the blob with the component), then send the component
      // fileIds with the message — the backend resolves them to AI
      // SDK file parts. While a generation is running the backend
      // saves this message for a follow-up generation.
      const uploaded: { fileId: string }[] = []
      for (const file of files) {
        // Backstop (pickAttachments already filters): never upload an
        // unsupported type and fail the generation downstream.
        if (!isSupportedAttachment(file.mediaType, file.filename)) {
          throw new Error(UNSUPPORTED_ATTACHMENT_MESSAGE)
        }
        // Materialize the blob from the picker URI — works for native
        // cache files and web blob URLs alike (see .one/docs/native/document-picker.md).
        const blob = await (await fetch(file.uri)).blob()
        if (blob.size > MAX_ATTACHMENT_SIZE_BYTES) {
          throw new Error('Files must be 20MB or smaller.')
        }
        const uploadUrl = await generateUploadUrl({})
        const response = await fetch(uploadUrl, {
          method: 'POST',
          headers: {
            'Content-Type': file.mediaType || blob.type || 'application/octet-stream',
          },
          body: blob,
        })
        if (!response.ok) {
          throw new Error(`Upload failed (${response.status})`)
        }
        const { storageId } = (await response.json()) as { storageId: string }
        const { fileId } = await registerUpload({
          storageId,
          filename: file.filename,
        })
        uploaded.push({ fileId })
      }
      const filesArg = uploaded.length > 0 ? { files: uploaded } : {}
      if (appId || threadId) {
        await sendMessage({ appId, threadId, prompt, ...filesArg })
      } else {
        const targetNames = targets.map((p) => platformNames[p]).join(', ')
        const text = home ? prompt + '\n\nBuild for ' + targetNames + '.' : prompt
        const result = await sendMessage({ prompt: text, ...filesArg })
        await router.push(`/threads/${result.threadId}`)
      }
    },
    [threadId, appId, home, sendMessage, router, generateUploadUrl, registerUpload, targets],
  )

  async function handleSubmit() {
    const prompt = draft.trim()
    const files = attachments
    if (!prompt && files.length === 0) return
    if (sending || voice.active || picking) return
    if (!isAuthenticated) {
      setNeedsSignIn(true)
      return
    }
    setSelecting(false)
    setChoosing(false)
    setSending(true)
    setFailedSend(false)
    setAttachmentError(null)
    try {
      await deliver(prompt, files)
      setDraft('')
      setAttachments([])
    } catch {
      setFailedSend(true)
    } finally {
      setSending(false)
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

  if (needsSignIn && !isAuthenticated) {
    return (
      <div className="scroll">
        <div className="auth sign-in stack">
          <button className="quiet" onClick={() => setNeedsSignIn(false)}>
            <Icon name="back" />
            Back to your idea
          </button>
          {isLoading ? <p role="status">Checking your account…</p> : <AuthScreen />}
        </div>
      </div>
    )
  }
  return (
    <div className={home ? 'scroll' : 'conversation'}>
      {!home && (
        <div className="chat-header">
          <Link className="quiet" href={app ? `/apps/${app._id}` : '/chats'}>
            <Icon name="back" />
            <span>{app?.name ?? 'Chats'}</span>
          </Link>
        </div>
      )}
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
          <span style={{ fontSize: 14, color: tokens.mutedForeground }}>Loading conversation…</span>
        </div>
      ) : messages.length === 0 ? (
        home ? null : (
          <div className="empty">
            {app
              ? 'What would you like to change in ' + app.name + '?'
              : 'Chat with Disposabl outside your apps.'}
          </div>
        )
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
                    {paginationStatus === 'LoadingMore' ? 'Loading…' : 'Load earlier messages'}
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

      <div className={home ? 'welcome' : 'reply'}>
        {home && (
          <div className="intro">
            <h1>What do you want to build?</h1>
            <p>Describe an app or game in your own words.</p>
          </div>
        )}
        {failedSend && (
          <div role="alert" style={bannerStyle}>
            <span>Couldn’t send your message. Your text and attachments are still here.</span>
            <button style={smallButtonStyle} onClick={() => void handleSubmit()}>
              Retry
            </button>
          </div>
        )}
        {attachmentError ? (
          <div role="alert" style={bannerStyle}>
            <span style={{ minWidth: 0 }}>{attachmentError}</span>
            <button type="button" style={smallButtonStyle} onClick={() => setAttachmentError(null)}>
              Dismiss
            </button>
          </div>
        ) : null}
        <div className="composer">
          <AttachmentChips
            attachments={attachments}
            onRemove={(id) =>
              !sending &&
              !picking &&
              setAttachments((current) => current.filter((file) => file.id !== id))
            }
          />
          <UI.TextArea
            value={joinSpeech(draft, voice.transcript)}
            readOnly={voice.active || sending}
            onValueChange={(next) => setDraft(next)}
            placeholder={
              home
                ? 'A racing game set in space…'
                : app
                  ? 'What should we change?'
                  : 'Message Disposabl…'
            }
            aria-label="Message Disposabl"
            enterKeyHint="send"
            rows={home ? 3 : 2}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              border: 0,
              backgroundColor: 'transparent',
              color: tokens.foreground,
              minHeight: home ? 66 : 44,
              fontSize: 16,
              lineHeight: '22px',
              fontFamily: 'inherit',
              padding: 0,
            }}
            onKeyDown={(event) => {
              // Enter sends (and steers a running generation — the
              // composer stays enabled while streaming); Shift+Enter
              // inserts a newline.
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent?.isComposing) {
                event.preventDefault()
                void handleSubmit()
              }
            }}
          />
          {voice.error && (
            <div role="alert" className="cluster caption">
              <span className="grow">{voice.error}</span>
              <button
                type="button"
                aria-label="Dismiss dictation error"
                className="quiet icon"
                onClick={voice.dismiss}
              >
                <Icon name="close" />
              </button>
            </div>
          )}
          <div className="between compose-actions">
            <div className="cluster">
              <button
                type="button"
                aria-label="Attach files"
                className="quiet icon"
                disabled={
                  picking || voice.active || sending || attachments.length >= MAX_ATTACHMENTS
                }
                onClick={() => {
                  if (One.platform === 'ios' || One.platform === 'android') {
                    setSelecting(false)
                    setChoosing(!choosing)
                  } else void pickAttachments()
                }}
              >
                <Icon name="attach" size={21} />
              </button>
              {home && !voice.active && (
                <button
                  type="button"
                  className="quiet target"
                  aria-label={targetLabel}
                  aria-expanded={selecting}
                  onClick={() => {
                    setChoosing(false)
                    setSelecting(!selecting)
                  }}
                >
                  <Icon name="devices" />
                  <span>{targetLabel}</span>
                  <Icon name="down" size={14} />
                </button>
              )}
              {voice.active && (
                <span role="status" className="caption">
                  {voice.phase === 'requesting'
                    ? 'Starting…'
                    : voice.phase === 'finishing'
                      ? 'Finishing…'
                      : 'Listening…'}
                </span>
              )}
            </div>
            <div className="cluster">
              {voice.active && (
                <button className="quiet" onClick={voice.cancel}>
                  Cancel
                </button>
              )}
              <button
                type="button"
                aria-label={voice.active ? 'Stop dictation' : 'Dictate message'}
                className={voice.active ? 'quiet icon recording' : 'quiet icon'}
                disabled={
                  sending || picking || voice.phase === 'requesting' || voice.phase === 'finishing'
                }
                onClick={() => {
                  setChoosing(false)
                  setSelecting(false)
                  void voice.toggle()
                }}
              >
                <Icon name={voice.active ? 'stop' : 'mic'} size={21} />
              </button>
              {voice.active ? null : isBusy ? (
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
                    opacity: draft.trim() || attachments.length > 0 ? 1 : 0.35,
                  }}
                  disabled={sending || picking || (!draft.trim() && attachments.length === 0)}
                  onClick={() => void handleSubmit()}
                >
                  {sending ? '…' : <Icon name="arrow" size={22} />}
                </button>
              )}
            </div>
          </div>
          {choosing && (
            <div className="cluster">
              <button className="secondary" onClick={() => void pickAttachments(true)}>
                Photos
              </button>
              <button className="secondary" onClick={() => void pickAttachments()}>
                Files
              </button>
            </div>
          )}
          {selecting && <PlatformChoices selected={targets} onChange={setTargets} />}
        </div>
        {home && <Examples />}
      </div>
    </div>
  )
}
