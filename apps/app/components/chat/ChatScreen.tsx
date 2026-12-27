import { One, platform, useKeyboardValues, useSafeAreaInsets, type VirtualListHandle } from 'one'
import { ContextMenu, MediaViewer, TextArea, VirtualList } from 'one/ui'
import { Values } from 'one/values'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  inferAttachmentKind,
  uploadPendingAttachments,
  type PendingAttachment,
} from '../../lib/attachments'
import {
  copyText,
  fileToPreviewUri,
  hapticImpact,
  hapticNotification,
  hapticSelection,
  revokePreviewUri,
} from '../../lib/native'
import {
  computeElapsedSeconds,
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
import { PLATFORM_LABELS, PlatformTargetsDropdown } from '../design/PlatformSelector'
import { ScrollEdgeFade } from '../design/ScrollEdgeFade'
import { WorkspaceOfflineError } from '../../lib/workspaceData'
import {
  useChatDraft,
  useChatMessages,
  useWorkspaceActions,
  useWorkspaceApps,
} from '../shell/WorkspaceContext'
import { AttachTrigger } from './AttachTrigger'
import { ChatBillingCard, ChatConnectionsCard, parseChatGate } from './ChatOnboardingCards'
import { DictationButton } from './DictationControls'
import { MessageMarkdown } from './MessageMarkdown'

const CONSUMER_KEYS = ['web', 'ios', 'android', 'macos'] as const

/** Match an app card ONLY when the message actually performed build/preview work referencing that app. */
const BUILD_RESULT_WORK_RE = /(preview|updated|built|deployed|shipped|pushed|ota|verified)/i

type CompiledAppMatcher = {
  app: AppItem
  slugRe: RegExp | null
  nameRe: RegExp | null
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function compileAppMatchers(apps: readonly AppItem[]): CompiledAppMatcher[] {
  return apps.map((app) => {
    const slug = app.slug.trim()
    const name = app.name.trim()
    return {
      app,
      slugRe: slug.length >= 3 ? new RegExp(`\\b${escapeRegExp(slug)}\\b`, 'i') : null,
      nameRe: name.length >= 4 ? new RegExp(`\\b${escapeRegExp(name)}\\b`, 'i') : null,
    }
  })
}

function matchBuildResultApp(
  msg: ChatMessageItem,
  matchers: readonly CompiledAppMatcher[],
): AppItem | null {
  if (msg.working || msg.toolSteps.length === 0) return null
  if (!BUILD_RESULT_WORK_RE.test(msg.text)) return null
  for (const { app, slugRe, nameRe } of matchers) {
    if (slugRe?.test(msg.text)) return app
    if (nameRe?.test(msg.text)) return app
  }
  return null
}

function ActiveBuildDivider({ startedAt }: { startedAt?: number }) {
  const [fallbackStart] = useState(() => Date.now())
  const anchor = startedAt && startedAt > 0 ? startedAt : fallbackStart
  const [tickSec, setTickSec] = useState(() => computeElapsedSeconds(anchor))
  useEffect(() => {
    setTickSec(computeElapsedSeconds(anchor))
    const timer = setInterval(() => setTickSec(computeElapsedSeconds(anchor)), 1000)
    return () => clearInterval(timer)
  }, [anchor])
  return (
    <div role="status" className="ds-chat-working">
      <span className="ds-chat-working-line" aria-hidden="true" />
      <span className="ds-chat-working-pill">
        <DisposablInlineLoader />
        <span className="ds-tabular">Working for {formatDuration(tickSec)}</span>
      </span>
      <span className="ds-chat-working-line" aria-hidden="true" />
    </div>
  )
}

function WorkedDivider({ seconds }: { seconds: number }) {
  return (
    <div className="ds-chat-working">
      <span className="ds-chat-working-line" aria-hidden="true" />
      <span className="ds-chat-working-pill">
        <span>Worked for {formatDuration(seconds)}</span>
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
          <Glyph name="alert" size={13} color="var(--ds-error)" />
        ) : (
          <Glyph name="check" size={13} color="var(--ds-ink-muted)" />
        )}
        <span>{label}</span>
        <Glyph
          name={open ? 'chevron-down' : 'chevron-right'}
          size={12}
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

function EmptyChatState({
  onCreateApp,
  duoRightPad,
}: {
  onCreateApp: () => void
  duoRightPad?: number
}) {
  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center',
        padding: '28px 20px 20px',
        ...(duoRightPad ? { paddingRight: duoRightPad } : null),
        boxSizing: 'border-box',
      }}
    >
      <div className="ds-chat-hero" style={{ gap: 20 }}>
        <DisposablMark size={38} />
        <button
          type="button"
          className="ds-btn ds-coral-pill"
          aria-label="Create App"
          onClick={() => {
            hapticImpact('light')
            onCreateApp()
          }}
          style={{ minHeight: 44, padding: '0 22px', borderRadius: 999, gap: 8, fontSize: 14.5 }}
        >
          <Glyph name="plus" size={16} />
          <span>Create App</span>
        </button>
      </div>
    </div>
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
  const { chatActive, isDemo } = useWorkspaceApps()
  const { sendChatMessage, stopChatMessage, generateUploadUrl, showToast } = useWorkspaceActions()
  const { chatDraft, setChatDraft } = useChatDraft()
  const [pendingFiles, setPendingFiles] = useState<PendingAttachment[]>([])
  const [targets, setTargets] = useState<PlatformKey[]>(['web', 'ios', 'android'])
  const pendingFilesRef = useRef<PendingAttachment[]>([])
  pendingFilesRef.current = pendingFiles
  const [sending, setSending] = useState(false)
  const [focused, setFocused] = useState(false)
  const voice = useDictation(setChatDraft)

  useEffect(() => {
    return () => {
      for (const att of pendingFilesRef.current) revokePreviewUri(att.uri)
    }
  }, [])

  useEffect(() => {
    if (voice.error) {
      showToast(voice.error, 'error')
      voice.dismiss()
    }
  }, [voice.error, voice.dismiss, showToast])

  const handleAddFiles = useCallback((items: PendingAttachment[]) => {
    setPendingFiles((prev) => [...prev, ...items].slice(0, 5))
  }, [])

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
    const isDefaultTargets =
      targets.length === 3 &&
      targets.includes('web') &&
      targets.includes('ios') &&
      targets.includes('android')
    const outbound =
      isFirstScreen && !isDefaultTargets && text
        ? `${text}\n\nPlatforms: ${targets.map((key) => PLATFORM_LABELS[key]).join(', ')}`
        : text
    try {
      const uploaded = await uploadPendingAttachments(filesToSend, generateUploadUrl)
      const result = await sendChatMessage(outbound, uploaded)
      if (!isDemo) {
        for (const att of filesToSend) revokePreviewUri(att.uri)
      }
      if (result?.steered) showToast('Queued — steering active build')
    } catch (err) {
      hapticNotification('error')
      setChatDraft(text)
      setPendingFiles(filesToSend)
      showToast(
        err instanceof WorkspaceOfflineError ? err.message : 'Could not send message',
        'error',
      )
    } finally {
      setSending(false)
    }
  }

  const { height: keyboardHeight } = useKeyboardValues()
  const insets =
    typeof useSafeAreaInsets === 'function'
      ? useSafeAreaInsets()
      : { top: 0, right: 0, bottom: 0, left: 0 }
  const duoRightPad =
    platform === 'ios' && !compact && insets.right >= 12 && insets.left < 12
      ? Math.max(58, insets.right + 44)
      : undefined
  const composerMotion = useMemo(
    () =>
      platform === 'ios'
        ? {
            translateY: Values.multiply(Values.max(0, Values.subtract(keyboardHeight, 96)), -1),
          }
        : platform === 'android'
          ? {
              translateY: Values.multiply(Values.max(0, Values.subtract(keyboardHeight, 80)), -1),
            }
          : undefined,
    [keyboardHeight],
  )
  const liveDraft =
    voice.phase === 'listening' ? joinSpeech(chatDraft, voice.transcript) : chatDraft
  const hasContent = Boolean(liveDraft.trim() || pendingFiles.length)
  const expanded = isFirstScreen || focused || hasContent || voice.active || pendingFiles.length > 0
  const showSendBtn = !chatActive || hasContent || sending
  const outerClass = compact
    ? 'ds-chat-composer-outer is-compact'
    : `ds-chat-composer-outer ds-chat-composer-wrap${platform === 'ios' ? ' is-ios-lift' : ''}`
  const isNativeComposer = platform === 'ios' || platform === 'android' || platform === 'macos'
  const composerRadius = platform === 'android' ? 28 : expanded ? 22 : 28

  const composerBody = (
    <>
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
                onClick={() => {
                  revokePreviewUri(att.uri)
                  setPendingFiles((p) => p.filter((x) => x.id !== att.id))
                }}
              >
                <Glyph name="close" size={11} />
              </button>
            </div>
          ))}
        </div>
      ) : null}

      <div className={`ds-chat-composer-inner${expanded ? ' is-expanded' : ''}`}>
        <AttachTrigger
          count={pendingFiles.length}
          disabled={sending}
          onAdd={handleAddFiles}
          onError={(msg) => showToast(msg, 'error')}
        />

        <TextArea
          aria-label="Chat message"
          rows={expanded ? 3 : 1}
          placeholder={
            voice.phase === 'listening'
              ? 'Listening…'
              : chatActive
                ? 'Steer build or add instructions'
                : isFirstScreen
                  ? 'Describe what you want to build'
                  : 'Message Disposabl'
          }
          value={liveDraft}
          onValueChange={setChatDraft}
          onKeyDown={
            platform === 'web' || platform === 'macos'
              ? (event) => {
                  if (
                    event.key === 'Enter' &&
                    (!event.shiftKey || event.metaKey || event.ctrlKey)
                  ) {
                    event.preventDefault()
                    void handleSend()
                  }
                }
              : undefined
          }
          onPaste={(event) => {
            const files = event.clipboardData?.files
            if (!files?.length || pendingFiles.length >= 5) return
            const added: PendingAttachment[] = []
            for (const file of files) {
              if (pendingFiles.length + added.length >= 5) break
              const pasted = file as unknown as { name?: string; type?: string }
              const mediaType = pasted.type || 'application/octet-stream'
              const uri = fileToPreviewUri(file)
              if (!uri) continue
              added.push({
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                filename:
                  pasted.name || (mediaType.startsWith('image/') ? 'Pasted image' : 'Pasted file'),
                mediaType,
                uri,
                kind: inferAttachmentKind(mediaType, pasted.name),
              })
            }
            if (added.length) {
              const plainText =
                typeof event.clipboardData?.getData === 'function'
                  ? event.clipboardData.getData('text/plain')
                  : ''
              if (!plainText.trim()) event.preventDefault()
              handleAddFiles(added)
            }
          }}
          onFocus={() => {
            setFocused(true)
            onFocusInput?.()
          }}
          onBlur={() => setFocused(false)}
          className={`ds-chat-textarea ds-cc-input resize-none${expanded ? ' is-expanded' : ''}`}
        />

        <div className="ds-cc-trailing">
          {isFirstScreen ? (
            <PlatformTargetsDropdown value={targets} onChange={setTargets} side="top" align="end" />
          ) : null}
          <DictationButton
            phase={voice.phase}
            disabled={sending}
            quietActive={hasContent}
            size={38}
            onPress={() => void voice.toggle()}
          />

          {chatActive ? (
            <button
              type="button"
              className="ds-btn ds-chat-send-btn is-stop"
              aria-label="Stop response"
              onClick={() => {
                hapticImpact('light')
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
    </>
  )

  return (
    <div
      className={outerClass}
      style={{
        position: 'relative',
        ...(duoRightPad ? { paddingRight: duoRightPad } : null),
      }}
      motion={composerMotion}
    >
      {showScrollBottom ? (
        <div
          className="ds-chat-scroll-bottom-wrap"
          style={duoRightPad ? { paddingRight: duoRightPad } : undefined}
        >
          <DsGlass interactive style={{ borderRadius: 999, pointerEvents: 'auto' }}>
            <button
              type="button"
              className="ds-btn ds-chat-scroll-bottom is-glass"
              aria-label="Scroll to bottom"
              onClick={() => {
                hapticSelection()
                onScrollBottom()
              }}
            >
              <Glyph name="arrow-down" size={16} />
            </button>
          </DsGlass>
        </div>
      ) : null}

      {isNativeComposer ? (
        <DsGlass
          className={`ds-chat-composer-card is-glass${expanded ? ' is-expanded' : ''}`}
          style={{ borderRadius: composerRadius }}
        >
          {composerBody}
        </DsGlass>
      ) : (
        <div className={`ds-chat-composer-card${expanded ? ' is-expanded' : ''}`}>
          {composerBody}
        </div>
      )}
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
  const { chatActive, apps } = useWorkspaceApps()
  const { sendChatMessage, reportContent, selectApp, startNewApp, showToast } =
    useWorkspaceActions()
  const appMatchers = useMemo(() => compileAppMatchers(apps), [apps])
  const listRef = useRef<VirtualListHandle>(null)
  const [showScrollBottom, setShowScrollBottom] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [reportedId, setReportedId] = useState<string | null>(null)

  const handleCopy = useCallback(
    async (id: string, text: string) => {
      try {
        await copyText(text)
        hapticNotification('success')
        setCopiedId(id)
        setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 1600)
      } catch {
        hapticNotification('error')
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
        hapticNotification('error')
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

  // Anchor active and completed elapsed durations to the triggering turn start timestamp
  // so multi-step action handoffs, tab switches, and reloads never reset the timer.
  const { startedAtById, workedSecondsById } = useMemo(() => {
    const started = new Map<string, number>()
    const worked = new Map<string, number>()
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i]!
      if (msg.role !== 'assistant') continue
      const prev = i > 0 ? messages[i - 1] : null
      const start = prev && prev.role === 'user' ? prev.createdAt : msg.createdAt
      started.set(msg.id, start)
      if (!msg.working && msg.toolSteps.length > 0 && msg.completedAt && msg.completedAt > start) {
        const sec = Math.round((msg.completedAt - start) / 1000)
        if (sec >= 2 && sec <= 3600) worked.set(msg.id, sec)
      }
    }
    return { startedAtById: started, workedSecondsById: worked }
  }, [messages])

  const lastUserMessageStartedAt = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (m?.role === 'user') return m.createdAt
    }
    return undefined
  }, [messages])

  const lastMessageId = messages[messages.length - 1]?.id ?? null

  const renderMessage = useCallback(
    (msg: ChatMessageItem) => {
      const wrapClass = `ds-chat-msg-wrap${compact ? ' is-compact' : ''}`
      if (msg.role === 'user') {
        const imageAtts = msg.attachments.filter((a) => a.kind === 'image' && Boolean(a.url))
        const fileAtts = msg.attachments.filter((a) => a.kind !== 'image' || !a.url)
        return (
          <div className={wrapClass}>
            <article className={`ds-chat-user${compact ? ' is-compact' : ''}`}>
              {imageAtts.length > 0 ? (
                <MediaViewer
                  items={imageAtts.map((a, idx) => ({
                    id: `${a.url}-${idx}`,
                    url: a.url,
                    title: a.filename,
                  }))}
                >
                  <div className="ds-chat-att-row">
                    {imageAtts.map((att, aIdx) => (
                      <MediaViewer.Thumbnail
                        key={`${att.url}-${aIdx}`}
                        index={aIdx}
                        className="ds-btn"
                        aria-label={`View ${att.filename}`}
                        style={{ borderRadius: 16, overflow: 'hidden', padding: 0 }}
                      >
                        <img
                          src={att.url}
                          alt={att.filename}
                          style={{
                            width: imageAtts.length === 1 ? 200 : 96,
                            height: imageAtts.length === 1 ? 140 : 96,
                            objectFit: 'cover',
                            borderRadius: 16,
                            border: '1px solid var(--ds-border)',
                            display: 'block',
                          }}
                        />
                      </MediaViewer.Thumbnail>
                    ))}
                  </div>
                </MediaViewer>
              ) : null}
              {fileAtts.length > 0 ? (
                <div className="ds-chat-att-row">
                  {fileAtts.map((att, aIdx) => (
                    <span key={aIdx} className="ds-chat-att-chip">
                      <Glyph name="attach" size={13} />
                      <span>{att.filename}</span>
                    </span>
                  ))}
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

      const mentionedApp = matchBuildResultApp(msg, appMatchers)
      const workedSec = workedSecondsById.get(msg.id)
      const useContextMenu =
        (platform === 'ios' || platform === 'android' || platform === 'macos') && !msg.working
      const isTouchMobile = platform === 'ios' || platform === 'android'

      const articleNode = (
        <article className="ds-chat-assistant">
          {msg.working ? (
            <ActiveBuildDivider startedAt={startedAtById.get(msg.id) ?? msg.createdAt} />
          ) : workedSec ? (
            <WorkedDivider seconds={workedSec} />
          ) : null}
          <ToolStepsDisclosure steps={msg.toolSteps} />
          <div className="ds-chat-assistant-body">
            <MessageMarkdown text={msg.text} streaming={msg.working} />
          </div>

          {mentionedApp ? (
            <button
              type="button"
              className="ds-btn ds-chat-app-link"
              aria-label={`Open ${mentionedApp.name}`}
              onClick={() => {
                hapticSelection()
                selectApp(mentionedApp._id, true)
              }}
            >
              <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
                <AppGlyphTile
                  name={mentionedApp.name}
                  slug={mentionedApp.slug}
                  iconUrl={mentionedApp.iconUrl}
                  size={32}
                />
                <div className="ds-row" style={{ minWidth: 0, gap: 8 }}>
                  <span
                    className="ds-truncate"
                    style={{ fontSize: 14, fontWeight: 630, color: 'var(--ds-ink)' }}
                  >
                    {mentionedApp.name}
                  </span>
                  <span className="ds-row" style={{ gap: 5 }}>
                    {CONSUMER_KEYS.filter((p) => mentionedApp.platforms.includes(p)).map((p) => (
                      <PlatformIcon key={p} platform={p} size={12.5} />
                    ))}
                  </span>
                </div>
              </div>
              <Glyph name="chevron-right" size={14} color="var(--ds-ink-muted)" />
            </button>
          ) : null}

          {!msg.working && !isTouchMobile ? (
            <div className="ds-chat-actions">
              <button
                type="button"
                className="ds-btn ds-chat-mini-btn"
                aria-label="Copy response"
                onClick={() => void handleCopy(msg.id, msg.text)}
              >
                <Glyph
                  name={copiedId === msg.id ? 'check' : 'copy'}
                  size={14}
                  color={copiedId === msg.id ? 'var(--ds-emerald)' : undefined}
                />
              </button>
              <button
                type="button"
                className="ds-btn ds-chat-mini-btn"
                aria-label="Report response"
                disabled={reportedId === msg.id}
                onClick={() => void handleReport(msg.id, msg.text)}
              >
                <Glyph name={reportedId === msg.id ? 'check' : 'flag'} size={13.5} />
              </button>
            </div>
          ) : null}
        </article>
      )

      return (
        <div className={wrapClass}>
          {useContextMenu ? (
            <ContextMenu.Root>
              <ContextMenu.Trigger>{articleNode}</ContextMenu.Trigger>
              <ContextMenu.Popup className="ds-menu-popup">
                <ContextMenu.Item
                  className="ds-menu-item"
                  onClick={() => void handleCopy(msg.id, msg.text)}
                >
                  <ContextMenu.ItemIcon ios={{ name: 'doc.on.doc' }}>
                    <Glyph name="copy" size={14} />
                  </ContextMenu.ItemIcon>
                  Copy response
                </ContextMenu.Item>
                <ContextMenu.Item
                  className="ds-menu-item"
                  disabled={reportedId === msg.id}
                  onClick={() => void handleReport(msg.id, msg.text)}
                >
                  <ContextMenu.ItemIcon ios={{ name: 'flag' }}>
                    <Glyph name="flag" size={13.5} />
                  </ContextMenu.ItemIcon>
                  {reportedId === msg.id ? 'Reported' : 'Report response'}
                </ContextMenu.Item>
              </ContextMenu.Popup>
            </ContextMenu.Root>
          ) : (
            articleNode
          )}
        </div>
      )
    },
    [
      appMatchers,
      compact,
      copiedId,
      handleContinueAfterGate,
      handleCopy,
      handleReport,
      lastMessageId,
      reportedId,
      selectApp,
      startedAtById,
      workedSecondsById,
    ],
  )

  const headerNode = hasMoreMessages ? (
    <div className="ds-chat-earlier">
      <DsGlass interactive style={{ borderRadius: 999 }}>
        <button
          type="button"
          className="ds-btn ds-chat-earlier-btn is-glass"
          aria-label="Load earlier messages"
          disabled={loadingEarlier}
          onClick={() => {
            hapticSelection()
            loadEarlierMessages()
          }}
        >
          {loadingEarlier ? <DisposablInlineLoader /> : <Glyph name="history" size={14} />}
          <span>
            Load earlier messages
            {remainingEarlierCount > 0 ? ` (${remainingEarlierCount})` : ''}
          </span>
        </button>
      </DsGlass>
    </div>
  ) : null

  const footerNode =
    chatActive && !hasWorkingAssistant ? (
      <div className={`ds-chat-msg-wrap${compact ? ' is-compact' : ''}`}>
        <ActiveBuildDivider startedAt={lastUserMessageStartedAt} />
      </div>
    ) : null

  const isFirstScreen = !chatLoading && messages.length === 0 && !chatActive
  const screenInsets =
    typeof useSafeAreaInsets === 'function'
      ? useSafeAreaInsets()
      : { top: 0, right: 0, bottom: 0, left: 0 }
  const screenDuoRightPad =
    platform === 'ios' && !compact && screenInsets.right >= 12 && screenInsets.left < 12
      ? Math.max(58, screenInsets.right + 44)
      : undefined

  const prefetchMessage = useCallback(
    (m: ChatMessageItem) => (m.role === 'assistant' && m.text ? { markdown: m.text } : undefined),
    [],
  )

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
        <EmptyChatState onCreateApp={startNewApp} duoRightPad={screenDuoRightPad} />
      ) : (
        <ScrollEdgeFade top={16} bottom={10} style={{ flex: 1, minHeight: 0, width: '100%' }}>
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
            prefetchItem={platform === 'android' ? undefined : prefetchMessage}
            renderItem={renderMessage}
            header={headerNode}
            footer={footerNode}
            style={{ flex: 1, minHeight: 0, width: '100%' }}
            contentStyle={{
              padding: compact
                ? '16px 14px 18px'
                : platform === 'android'
                  ? '22px 16px 24px'
                  : '18px 16px 22px',
              ...(screenDuoRightPad ? { paddingRight: screenDuoRightPad } : null),
              boxSizing: 'border-box',
            }}
          />
        </ScrollEdgeFade>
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
