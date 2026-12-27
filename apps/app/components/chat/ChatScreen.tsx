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
import { cn } from '@disposabl/kit/client/ui/utils'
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

const BTN_BASE =
  'inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 font-sans select-none transition-colors duration-[140ms] ease-ds motion-reduce:transition-none active:opacity-80 disabled:cursor-default disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const SEND_BTN_BASE = cn(
  BTN_BASE,
  'h-11 w-11 min-h-11 min-w-11 sm:h-[38px] sm:w-[38px] sm:min-h-[38px] sm:min-w-[38px] rounded-full border-0 p-0',
)
const MINI_BTN_CLASS = cn(
  BTN_BASE,
  'h-9 w-9 min-h-9 min-w-9 rounded-full border-0 bg-transparent p-0 text-ds-ink-muted hover:bg-ds-hover hover:text-ds-ink',
)
const MENU_POPUP_CLASS =
  'z-[70] min-w-[200px] rounded-xl border border-ds-border-strong bg-ds-elevated p-1 shadow-ds-md'
const MENU_ITEM_CLASS =
  'flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-2 text-start text-[13px] font-medium text-ds-ink box-border hover:bg-ds-hover data-[highlighted]:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const MSG_WRAP_CLASS = 'mx-auto flex w-full flex-col pb-[18px] box-border'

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
    <div role="status" className="flex w-full items-center gap-2.5 py-1">
      <span className="h-px flex-1 bg-ds-border" aria-hidden="true" />
      <span className="inline-flex shrink-0 items-center gap-[7px] text-xs font-medium tabular-nums text-ds-ink-muted">
        <DisposablInlineLoader />
        <span>Working for {formatDuration(tickSec)}</span>
      </span>
      <span className="h-px flex-1 bg-ds-border" aria-hidden="true" />
    </div>
  )
}

function WorkedDivider({ seconds }: { seconds: number }) {
  return (
    <div className="flex w-full items-center gap-2.5 py-1">
      <span className="h-px flex-1 bg-ds-border" aria-hidden="true" />
      <span className="inline-flex shrink-0 items-center gap-[7px] text-xs font-medium tabular-nums text-ds-ink-muted">
        <span>Worked for {formatDuration(seconds)}</span>
      </span>
      <span className="h-px flex-1 bg-ds-border" aria-hidden="true" />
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
        className={cn(
          BTN_BASE,
          '-ms-1.5 min-h-9 gap-1.5 rounded-lg border-0 bg-transparent px-1.5 text-[13px] font-medium tabular-nums text-ds-ink-muted hover:bg-ds-hover hover:text-ds-ink',
        )}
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
        <div className="mt-1.5 flex flex-col gap-1.5 rounded-[14px] border border-ds-border bg-ds-surface px-3 py-2.5">
          {steps.map((step, i) => (
            <div
              key={i}
              className="flex items-center gap-2 font-mono text-xs text-ds-ink-secondary"
            >
              <span
                className={cn(
                  'h-1.5 w-1.5 shrink-0 rounded-full',
                  step.exitCode && step.exitCode !== 0 ? 'bg-ds-error' : 'bg-ds-emerald',
                )}
              />
              <span className="min-w-0 truncate">{step.command || step.name}</span>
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
      className="flex min-h-0 w-full flex-1 flex-col items-center justify-center px-5 pt-7 pb-5 box-border"
      style={duoRightPad ? { paddingRight: duoRightPad } : undefined}
    >
      <div className="flex w-full max-w-[520px] flex-col items-center gap-5">
        <DisposablMark size={38} />
        <button
          type="button"
          className={cn(
            BTN_BASE,
            'min-h-11 rounded-full border-0 bg-ds-coral px-[22px] text-[14.5px] font-medium text-ds-accent-ink hover:bg-ds-accent-hover',
          )}
          aria-label="Create App"
          onClick={() => {
            hapticImpact('light')
            onCreateApp()
          }}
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
  const isNativeComposer = platform === 'ios' || platform === 'android' || platform === 'macos'

  const composerBody = (
    <>
      {pendingFiles.length > 0 ? (
        <div className="flex flex-wrap gap-2 px-1 pt-0.5">
          {pendingFiles.map((att) => (
            <div
              key={att.id}
              className={cn(
                'relative inline-flex items-center gap-1.5 rounded-xl border border-ds-border bg-ds-surface-2',
                att.kind === 'image' ? 'p-0' : 'px-2.5 py-1.5',
              )}
            >
              {att.kind === 'image' ? (
                <img
                  src={att.uri}
                  alt={att.filename}
                  className="h-[50px] w-[50px] rounded-[11px] object-cover"
                />
              ) : (
                <>
                  <Glyph name="attach" size={13} />
                  <span className="max-w-[120px] min-w-0 truncate text-xs">{att.filename}</span>
                </>
              )}
              <button
                type="button"
                className={cn(
                  BTN_BASE,
                  'h-5 w-5 rounded-full border-0 bg-black/72 p-0 text-white',
                  att.kind === 'image' && 'absolute -top-[5px] -end-[5px]',
                )}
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

      <div
        className={cn(
          'flex flex-row items-center gap-[7px]',
          expanded ? 'flex-wrap justify-between gap-y-2' : 'flex-nowrap',
        )}
      >
        <AttachTrigger
          count={pendingFiles.length}
          disabled={sending}
          className={expanded ? 'order-2' : 'order-1'}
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
          className={cn(
            'min-w-0 resize-none border-0 bg-transparent font-sans text-[15.5px] text-ds-ink caret-ds-ink box-border focus:outline-none',
            expanded
              ? 'order-1 h-auto max-h-[150px] min-h-[52px] w-full shrink-0 grow-0 basis-full px-1.5 pt-1 pb-0.5 leading-[1.45]'
              : 'order-2 h-[34px] max-h-[34px] min-h-[34px] flex-1 px-0.5 py-[7px] leading-5',
          )}
        />

        <div
          className={cn(
            'order-3 flex shrink-0 flex-row items-center gap-1.5',
            expanded && 'ms-auto',
          )}
        >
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
              className={cn(SEND_BTN_BASE, 'bg-ds-inverse text-ds-inverse-ink')}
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
              className={cn(
                SEND_BTN_BASE,
                hasContent
                  ? 'bg-ds-accent text-ds-accent-ink'
                  : 'bg-[light-dark(rgba(16,26,50,0.07),rgba(248,245,239,0.1))] text-ds-ink-muted',
              )}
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
      className={cn(
        'relative mx-auto w-full shrink-0 box-border',
        compact
          ? 'max-w-full px-3 pt-2 pb-4'
          : platform === 'ios'
            ? 'max-w-[752px] px-4 pt-2 pb-[calc(76px+env(safe-area-inset-bottom,0px))]'
            : 'max-w-[752px] px-4 pt-2 pb-3.5 md:px-5 md:pb-4',
      )}
      style={duoRightPad ? { paddingRight: duoRightPad } : undefined}
      motion={composerMotion}
    >
      {showScrollBottom ? (
        <div
          className="pointer-events-none absolute inset-x-0 -top-12 z-20 flex justify-center"
          style={duoRightPad ? { paddingRight: duoRightPad } : undefined}
        >
          <DsGlass interactive className="pointer-events-auto rounded-full">
            <button
              type="button"
              className={cn(
                BTN_BASE,
                'pointer-events-auto h-10 w-10 rounded-full border-0 bg-transparent p-0 text-ds-ink shadow-none',
              )}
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
          className={cn(
            'flex flex-col gap-2 border-0 shadow-none contrast-more:border contrast-more:border-ds-border-strong',
            platform !== 'android' && 'bg-transparent contrast-more:bg-ds-glass-bg',
            platform === 'android'
              ? 'rounded-[28px]'
              : expanded
                ? 'rounded-[22px]'
                : 'rounded-[28px]',
            expanded ? 'p-3' : 'p-2',
          )}
        >
          {composerBody}
        </DsGlass>
      ) : (
        <div
          className={cn(
            'flex flex-col gap-2 border border-ds-border-strong bg-ds-surface shadow-ds-md',
            expanded ? 'rounded-2xl p-3' : 'rounded-[20px] p-2',
          )}
        >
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
      const wrapClass = cn(MSG_WRAP_CLASS, compact ? 'max-w-full' : 'max-w-[720px]')
      if (msg.role === 'user') {
        const imageAtts = msg.attachments.filter((a) => a.kind === 'image' && Boolean(a.url))
        const fileAtts = msg.attachments.filter((a) => a.kind !== 'image' || !a.url)
        return (
          <div className={wrapClass}>
            <article
              className={cn(
                'flex flex-col items-end gap-[5px] self-end',
                compact ? 'max-w-[88%]' : 'max-w-[80%]',
              )}
            >
              {imageAtts.length > 0 ? (
                <MediaViewer
                  items={imageAtts.map((a, idx) => ({
                    id: `${a.url}-${idx}`,
                    url: a.url,
                    title: a.filename,
                  }))}
                >
                  <div className="flex flex-wrap justify-end gap-2">
                    {imageAtts.map((att, aIdx) => (
                      <MediaViewer.Thumbnail
                        key={`${att.url}-${aIdx}`}
                        index={aIdx}
                        className={cn(BTN_BASE, 'overflow-hidden rounded-2xl p-0')}
                        aria-label={`View ${att.filename}`}
                      >
                        <img
                          src={att.url}
                          alt={att.filename}
                          className={cn(
                            'block rounded-2xl border border-ds-border object-cover',
                            imageAtts.length === 1 ? 'h-[140px] w-[200px]' : 'h-24 w-24',
                          )}
                        />
                      </MediaViewer.Thumbnail>
                    ))}
                  </div>
                </MediaViewer>
              ) : null}
              {fileAtts.length > 0 ? (
                <div className="flex flex-wrap justify-end gap-2">
                  {fileAtts.map((att, aIdx) => (
                    <span
                      key={aIdx}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-ds-border bg-ds-surface-2 px-2.5 py-1.5 text-xs"
                    >
                      <Glyph name="attach" size={13} />
                      <span>{att.filename}</span>
                    </span>
                  ))}
                </div>
              ) : null}
              <div
                className={cn(
                  'rounded-2xl rounded-ee-[6px] px-4 py-3 text-sm leading-normal whitespace-pre-wrap wrap-anywhere text-ds-bubble-user-ink',
                  platform === 'android' ? 'bg-ds-bubble-m3' : 'bg-ds-bubble-user',
                )}
              >
                {msg.text}
              </div>
              {msg.steered ? (
                <div className="flex items-center gap-2 px-1 text-xs text-ds-ink-muted">
                  <span className="inline-flex items-center gap-1 font-semibold text-ds-blue">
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
            <article className="flex flex-col gap-2 self-stretch">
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
            <article className="flex flex-col gap-2 self-stretch">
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
        <article className="flex flex-col gap-2 self-stretch">
          {msg.working ? (
            <ActiveBuildDivider startedAt={startedAtById.get(msg.id) ?? msg.createdAt} />
          ) : workedSec ? (
            <WorkedDivider seconds={workedSec} />
          ) : null}
          <ToolStepsDisclosure steps={msg.toolSteps} />
          <div className="wrap-anywhere text-sm leading-[1.6] text-ds-ink">
            <MessageMarkdown text={msg.text} streaming={msg.working} />
          </div>

          {mentionedApp ? (
            <button
              type="button"
              className={cn(
                BTN_BASE,
                'mt-1 w-full max-w-[360px] justify-between gap-3 rounded-xl border border-ds-border bg-ds-surface px-3 py-2.5 text-start hover:bg-ds-hover',
              )}
              aria-label={`Open ${mentionedApp.name}`}
              onClick={() => {
                hapticSelection()
                selectApp(mentionedApp._id, true)
              }}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <AppGlyphTile
                  name={mentionedApp.name}
                  slug={mentionedApp.slug}
                  iconUrl={mentionedApp.iconUrl}
                  size={32}
                />
                <div className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 truncate text-sm font-semibold text-ds-ink">
                    {mentionedApp.name}
                  </span>
                  <span className="flex items-center gap-[5px]">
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
            <div className="flex items-center gap-1 text-ds-ink-muted">
              <button
                type="button"
                className={MINI_BTN_CLASS}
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
                className={MINI_BTN_CLASS}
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
              <ContextMenu.Popup className={MENU_POPUP_CLASS}>
                <ContextMenu.Item
                  className={MENU_ITEM_CLASS}
                  onClick={() => void handleCopy(msg.id, msg.text)}
                >
                  <ContextMenu.ItemIcon ios={{ name: 'doc.on.doc' }}>
                    <Glyph name="copy" size={14} />
                  </ContextMenu.ItemIcon>
                  Copy response
                </ContextMenu.Item>
                <ContextMenu.Item
                  className={MENU_ITEM_CLASS}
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
    <div className="flex justify-center pt-0.5 pb-2.5">
      <DsGlass interactive className="rounded-full">
        <button
          type="button"
          className={cn(
            BTN_BASE,
            'min-h-[38px] gap-[7px] rounded-full border-0 bg-transparent px-3.5 text-[13px] font-semibold tabular-nums text-ds-ink',
          )}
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
      <div className={cn(MSG_WRAP_CLASS, compact ? 'max-w-full' : 'max-w-[720px]')}>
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
    <section
      aria-label="Chat workspace"
      className="relative flex min-h-0 w-full flex-1 flex-col bg-ds-bg"
    >
      {chatLoading ? (
        <div className="flex flex-1 items-center justify-center p-10">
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
