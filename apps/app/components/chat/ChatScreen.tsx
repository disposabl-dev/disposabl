import { cn } from '@disposabl/kit/client/ui/utils'
import { One, platform, useKeyboardValues, useSafeAreaInsets, type VirtualListHandle } from 'one'
import { ContextMenu, MediaViewer, TextArea, VirtualList } from 'one/ui'
import { Values } from 'one/values'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  filesToPendingAttachments,
  uploadPendingAttachments,
  type PendingAttachment,
} from '../../lib/attachments'
import {
  copyText,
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
import { WorkspaceOfflineError } from '../../lib/workspaceData'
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
import {
  useChatDraft,
  useChatMessages,
  useWorkspaceActions,
  useWorkspaceApps,
  useWorkspaceUI,
} from '../shell/WorkspaceContext'
import { AttachTrigger } from './AttachTrigger'
import {
  ChatBillingCard,
  ChatConnectionsCard,
  ChatPostHogCard,
  parseChatGate,
  stripPostHogGateMarker,
} from './ChatOnboardingCards'
import { DictationButton } from './DictationControls'
import { MessageMarkdown } from './MessageMarkdown'

const CONSUMER_KEYS = ['web', 'ios', 'android', 'macos'] as const
const BUILD_RESULT_RE = /(preview|updated|built|deployed|shipped|pushed|ota|verified)/i
const BTN =
  'inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 font-sans select-none transition-colors duration-[140ms] ease-ds motion-reduce:transition-none active:opacity-80 disabled:cursor-default disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const SEND_BTN = cn(
  BTN,
  'h-11 w-11 min-h-11 min-w-11 sm:h-[38px] sm:w-[38px] sm:min-h-[38px] sm:min-w-[38px] rounded-full border-0 p-0',
)
const MINI_BTN = cn(
  BTN,
  'h-11 w-11 min-h-11 min-w-11 sm:h-9 sm:w-9 sm:min-h-9 sm:min-w-9 rounded-full border-0 bg-transparent p-0 text-ds-ink-muted hover:bg-ds-hover hover:text-ds-ink',
)
const MENU_ITEM =
  'flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-2 text-start text-[13px] font-medium text-ds-ink box-border hover:bg-ds-hover data-[highlighted]:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const MSG_WRAP = 'mx-auto flex w-full min-w-0 flex-col pb-[18px] box-border'

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function useDuoRightPad(compact: boolean): number | undefined {
  const insets = useSafeAreaInsets()
  return platform === 'ios' && !compact && insets.right >= 12 && insets.left < 12
    ? Math.max(58, insets.right + 44)
    : undefined
}

const StatusDivider = ({ role, children }: { role?: 'status'; children: ReactNode }) => (
  <div role={role} className="flex w-full items-center gap-2.5 py-1">
    <span className="h-px flex-1 bg-ds-border" aria-hidden="true" />
    <span className="inline-flex shrink-0 items-center gap-[7px] text-xs font-medium tabular-nums text-ds-ink-muted">
      {children}
    </span>
    <span className="h-px flex-1 bg-ds-border" aria-hidden="true" />
  </div>
)

function ActiveBuildDivider({ startedAt }: { startedAt?: number }) {
  const [fallback] = useState(() => Date.now())
  const anchor = startedAt && startedAt > 0 ? startedAt : fallback
  const [sec, setSec] = useState(() => computeElapsedSeconds(anchor))
  useEffect(() => {
    setSec(computeElapsedSeconds(anchor))
    const timer = setInterval(() => setSec(computeElapsedSeconds(anchor)), 1000)
    return () => clearInterval(timer)
  }, [anchor])
  return (
    <StatusDivider role="status">
      <DisposablInlineLoader />
      <span>Working for {formatDuration(sec)}</span>
    </StatusDivider>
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
          BTN,
          '-ms-1.5 min-h-11 sm:min-h-9 gap-1.5 rounded-lg border-0 bg-transparent px-1.5 text-[13px] font-medium tabular-nums text-ds-ink-muted hover:bg-ds-hover hover:text-ds-ink',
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
        ) : (
          <Glyph
            name={hasError ? 'alert' : 'check'}
            size={13}
            color={hasError ? 'var(--ds-error)' : 'var(--ds-ink-muted)'}
          />
        )}
        <span>{label}</span>
        <Glyph
          name={open ? 'chevron-down' : 'chevron-right'}
          size={12}
          color="var(--ds-ink-muted)"
        />
      </button>
      {open && (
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
      )}
    </div>
  )
}

function UserMessageRow({ msg, compact }: { msg: ChatMessageItem; compact: boolean }) {
  const imageAtts = msg.attachments.filter((a) => a.kind === 'image' && Boolean(a.url))
  const fileAtts = msg.attachments.filter((a) => a.kind !== 'image' || !a.url)
  return (
    <article
      data-ph-mask
      className={cn(
        'flex min-w-0 flex-col items-end gap-[5px] self-end',
        compact ? 'max-w-[88%]' : 'max-w-[85%] sm:max-w-[80%]',
      )}
    >
      {imageAtts.length > 0 && (
        <MediaViewer
          items={imageAtts.map((a, idx) => ({
            id: `${a.url}-${idx}`,
            url: a.url,
            title: a.filename,
          }))}
        >
          <div data-ph-block className="flex flex-wrap justify-end gap-2">
            {imageAtts.map((att, idx) => (
              <MediaViewer.Thumbnail
                key={`${att.url}-${idx}`}
                index={idx}
                className={cn(BTN, 'overflow-hidden rounded-2xl p-0')}
                aria-label={`View ${att.filename}`}
              >
                <img
                  data-ph-block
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
      )}
      {fileAtts.length > 0 && (
        <div className="flex flex-wrap justify-end gap-2">
          {fileAtts.map((att, idx) => (
            <span
              key={idx}
              className="inline-flex items-center gap-1.5 rounded-xl border border-ds-border bg-ds-surface-2 px-2.5 py-1.5 text-xs"
            >
              <Glyph name="attach" size={13} />
              <span>{att.filename}</span>
            </span>
          ))}
        </div>
      )}
      <div
        className={cn(
          'max-w-full rounded-2xl rounded-ee-[6px] px-4 py-3 text-[15px] leading-normal whitespace-pre-wrap wrap-anywhere text-ds-bubble-user-ink sm:text-sm',
          platform === 'android' ? 'bg-ds-bubble-m3' : 'bg-ds-bubble-user',
        )}
      >
        {msg.text}
      </div>
      {msg.steered && (
        <div className="flex items-center gap-2 px-1 text-xs text-ds-ink-muted">
          <span className="inline-flex items-center gap-1 font-semibold text-ds-blue">
            <Glyph name="steer" size={12} />
            <span>Queued</span>
          </span>
        </div>
      )}
    </article>
  )
}

function ChatComposer(p: {
  compact: boolean
  reserveBottomTabBar: boolean
  isFirstScreen: boolean
  showScrollBottom: boolean
  showMobileCanvasOverlay: boolean
  onScrollBottom: () => void
  onFocusInput?: () => void
}) {
  const { chatActive, isDemo, sandboxCanvas } = useWorkspaceApps()
  const { isSplit } = useWorkspaceUI()
  const {
    sendChatMessage,
    stopChatMessage,
    generateUploadUrl,
    setPreviewSheetOpen,
    resetAppSectionToDetails,
    showToast,
  } = useWorkspaceActions()
  const { chatDraft, setChatDraft } = useChatDraft()
  const [pendingFiles, setPendingFiles] = useState<PendingAttachment[]>([])
  const [targets, setTargets] = useState<PlatformKey[]>(['web', 'ios', 'android'])
  const [sending, setSending] = useState(false)
  const [focused, setFocused] = useState(false)
  const blurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const filesRef = useRef(pendingFiles)
  filesRef.current = pendingFiles
  const voice = useDictation(setChatDraft)
  const { height: keyboardHeight } = useKeyboardValues()
  const duoRightPad = useDuoRightPad(p.compact)

  useEffect(
    () => () => {
      if (blurTimerRef.current) clearTimeout(blurTimerRef.current)
      filesRef.current.forEach((a) => revokePreviewUri(a.uri))
    },
    [],
  )
  useEffect(() => {
    if (voice.error) {
      showToast(voice.error, 'error')
      voice.dismiss()
    }
  }, [voice.error, voice.dismiss, showToast])

  const handleAddFiles = useCallback(
    (items: PendingAttachment[]) => setPendingFiles((prev) => [...prev, ...items].slice(0, 5)),
    [],
  )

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
    const defaultTargets =
      targets.length === 3 &&
      targets.includes('web') &&
      targets.includes('ios') &&
      targets.includes('android')
    const outbound =
      p.isFirstScreen && !defaultTargets && text
        ? `${text}\n\nPlatforms: ${targets.map((k) => PLATFORM_LABELS[k]).join(', ')}`
        : text
    try {
      const uploaded = await uploadPendingAttachments(filesToSend, generateUploadUrl)
      const result = await sendChatMessage(outbound, uploaded)
      if (!isDemo) filesToSend.forEach((a) => revokePreviewUri(a.uri))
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

  const composerMotion = useMemo(() => {
    const offset = platform === 'ios' ? 96 : platform === 'android' ? 80 : 0
    return offset
      ? { translateY: Values.multiply(Values.max(0, Values.subtract(keyboardHeight, offset)), -1) }
      : undefined
  }, [keyboardHeight])

  const liveDraft =
    voice.phase === 'listening' ? joinSpeech(chatDraft, voice.transcript) : chatDraft
  const hasContent = Boolean(liveDraft.trim() || pendingFiles.length)
  const expanded =
    p.isFirstScreen || focused || hasContent || voice.active || pendingFiles.length > 0
  const isMobileNative = platform === 'ios' || platform === 'android'

  const body = (
    <>
      {pendingFiles.length > 0 && (
        <div data-ph-block className="flex flex-wrap gap-2 px-1 pt-0.5">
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
                  data-ph-block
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
                  BTN,
                  'h-5 w-5 rounded-full border-0 bg-black/72 p-0 text-white',
                  att.kind === 'image' && 'absolute -top-[5px] -end-[5px]',
                )}
                aria-label={`Remove ${att.filename}`}
                onClick={() => {
                  revokePreviewUri(att.uri)
                  setPendingFiles((prev) => prev.filter((x) => x.id !== att.id))
                }}
              >
                <Glyph name="close" size={11} />
              </button>
            </div>
          ))}
        </div>
      )}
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
          render={platform === 'ios' ? <textarea /> : undefined}
          aria-label="Chat message"
          rows={expanded ? 3 : 1}
          placeholder={
            voice.phase === 'listening'
              ? 'Listening…'
              : chatActive
                ? 'Steer build or add instructions'
                : p.isFirstScreen
                  ? 'Describe what you want to build'
                  : 'Message Disposabl'
          }
          value={liveDraft}
          onValueChange={setChatDraft}
          onKeyDown={
            platform === 'web' || platform === 'macos'
              ? (e) => {
                  if (e.key === 'Enter' && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
                    e.preventDefault()
                    void handleSend()
                  }
                }
              : undefined
          }
          onPaste={(e) => {
            const added = filesToPendingAttachments(
              e.clipboardData?.files,
              pendingFiles.length,
              5,
              (m) => (m.startsWith('image/') ? 'Pasted image' : 'Pasted file'),
            )
            if (!added.length) return
            if (
              !(
                typeof e.clipboardData?.getData === 'function'
                  ? e.clipboardData.getData('text/plain')
                  : ''
              ).trim()
            )
              e.preventDefault()
            handleAddFiles(added)
          }}
          onFocus={() => {
            if (blurTimerRef.current) {
              clearTimeout(blurTimerRef.current)
              blurTimerRef.current = null
            }
            setFocused(true)
            p.onFocusInput?.()
          }}
          onBlur={() => {
            if (blurTimerRef.current) clearTimeout(blurTimerRef.current)
            blurTimerRef.current = setTimeout(() => {
              blurTimerRef.current = null
              setFocused(false)
            }, 160)
          }}
          className={cn(
            'min-w-0 resize-none border-0 bg-transparent font-sans text-base text-ds-ink caret-ds-ink placeholder:text-ds-ink-muted placeholder:opacity-100 box-border focus:outline-none sm:text-[15.5px]',
            expanded
              ? 'order-1 h-auto max-h-[150px] min-h-[52px] w-full shrink-0 grow-0 basis-full px-1.5 pt-1 pb-0.5 leading-[1.45]'
              : 'order-2 h-11 max-h-11 min-h-11 flex-1 px-1 py-[10px] leading-6 sm:h-[34px] sm:max-h-[34px] sm:min-h-[34px] sm:px-0.5 sm:py-[7px] sm:leading-5',
          )}
        />
        <div
          className={cn(
            'order-3 flex min-w-0 shrink-0 flex-row flex-wrap items-center justify-end gap-1 sm:gap-1.5',
            expanded && 'ms-auto',
          )}
        >
          {p.isFirstScreen && (
            <PlatformTargetsDropdown value={targets} onChange={setTargets} side="top" align="end" />
          )}
          <DictationButton
            phase={voice.phase}
            disabled={sending}
            quietActive={hasContent}
            size={38}
            onPress={() => void voice.toggle()}
          />
          {chatActive && (
            <button
              type="button"
              className={cn(SEND_BTN, 'bg-ds-inverse text-ds-inverse-ink')}
              aria-label="Stop response"
              onClick={() => {
                hapticImpact('light')
                void stopChatMessage()
              }}
            >
              <Glyph name="stop" size={13} />
            </button>
          )}
          {(!chatActive || hasContent || sending) && (
            <button
              type="button"
              className={cn(
                SEND_BTN,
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
          )}
        </div>
      </div>
    </>
  )

  const showCanvasPill = p.showMobileCanvasOverlay && !isSplit && sandboxCanvas.running
  const canvasPillStarting = sandboxCanvas.boardStarting && !sandboxCanvas.boardReady
  const canvasPillBtn = showCanvasPill ? (
    <button
      type="button"
      className={cn(
        BTN,
        'gap-2 rounded-full border-0 bg-transparent px-4 text-[13px] font-medium text-ds-ink',
        platform === 'android' ? 'min-h-12' : 'min-h-11',
      )}
      aria-label={canvasPillStarting ? 'Open Canvas preview (starting)' : 'Open Canvas preview'}
      onClick={() => {
        hapticSelection()
        resetAppSectionToDetails()
        setPreviewSheetOpen(true)
      }}
    >
      {canvasPillStarting ? (
        <DisposablInlineLoader />
      ) : (
        <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-ds-emerald" />
      )}
      <Glyph name="split" size={14} color="var(--ds-ink-secondary)" />
      <span>Open Preview</span>
      <span className="text-xs font-normal text-ds-ink-muted">
        {canvasPillStarting ? 'Starting…' : 'Canvas'}
      </span>
      {platform !== 'android' ? (
        <Glyph name="chevron-right" size={13} color="var(--ds-ink-muted)" />
      ) : null}
    </button>
  ) : null

  return (
    <div
      className={cn(
        'relative mx-auto w-full shrink-0 box-border',
        p.compact
          ? p.reserveBottomTabBar
            ? 'max-w-full px-3 pt-2 pb-[max(100px,calc(76px+env(safe-area-inset-bottom,0px)))]'
            : 'max-w-full px-3 pt-2 pb-4'
          : platform === 'ios'
            ? 'max-w-[752px] px-4 pt-2 pb-[calc(76px+env(safe-area-inset-bottom,0px))]'
            : 'max-w-[752px] px-3 pt-1.5 pb-2.5 sm:px-4 sm:pt-2 sm:pb-3.5 md:px-5 md:pb-4',
      )}
      style={duoRightPad ? { paddingRight: duoRightPad } : undefined}
      motion={composerMotion}
    >
      {p.showScrollBottom && (
        <div
          className="pointer-events-none absolute inset-x-0 -top-12 z-20 flex justify-center"
          style={duoRightPad ? { paddingRight: duoRightPad } : undefined}
        >
          <DsGlass interactive className="pointer-events-auto rounded-full">
            <button
              type="button"
              className={cn(
                BTN,
                'pointer-events-auto h-11 w-11 rounded-full border-0 bg-transparent p-0 text-ds-ink shadow-none sm:h-10 sm:w-10',
              )}
              aria-label="Scroll to bottom"
              onClick={() => {
                hapticSelection()
                p.onScrollBottom()
              }}
            >
              <Glyph name="arrow-down" size={16} />
            </button>
          </DsGlass>
        </div>
      )}
      {canvasPillBtn ? (
        <div className="mb-2 flex justify-center">
          {isMobileNative ? (
            <DsGlass interactive className="rounded-full">
              {canvasPillBtn}
            </DsGlass>
          ) : (
            <div className="rounded-full border border-ds-border-strong bg-ds-surface shadow-ds-sm hover:bg-ds-hover">
              {canvasPillBtn}
            </div>
          )}
        </div>
      ) : null}
      {isMobileNative ? (
        <DsGlass
          className={cn(
            'flex flex-col gap-2 border-0 shadow-none contrast-more:border contrast-more:border-ds-border-strong',
            platform !== 'android' && 'bg-transparent contrast-more:bg-ds-glass-bg',
            platform === 'android' || !expanded ? 'rounded-[28px]' : 'rounded-[22px]',
            expanded ? 'p-3' : 'p-2',
          )}
        >
          {body}
        </DsGlass>
      ) : (
        <div
          className={cn(
            'flex flex-col gap-2 border border-ds-border-strong bg-ds-surface shadow-ds-md',
            expanded ? 'rounded-2xl p-3' : 'rounded-[20px] p-2',
          )}
        >
          {body}
        </div>
      )}
    </div>
  )
}

function MentionedAppCard({ app, onOpen }: { app: AppItem; onOpen: () => void }) {
  return (
    <button
      type="button"
      className={cn(
        BTN,
        'mt-1 w-full max-w-[360px] justify-between gap-3 rounded-xl border border-ds-border bg-ds-surface px-3 py-2.5 text-start hover:bg-ds-hover',
      )}
      aria-label={`Open ${app.name}`}
      onClick={() => {
        hapticSelection()
        onOpen()
      }}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <AppGlyphTile name={app.name} slug={app.slug} iconUrl={app.iconUrl} size={32} />
        <div className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate text-sm font-semibold text-ds-ink">{app.name}</span>
          <span className="flex items-center gap-[5px]">
            {CONSUMER_KEYS.filter((p) => app.platforms.includes(p)).map((p) => (
              <PlatformIcon key={p} platform={p} size={12.5} />
            ))}
          </span>
        </div>
      </div>
      <Glyph name="chevron-right" size={14} color="var(--ds-ink-muted)" />
    </button>
  )
}

export function ChatScreen({
  compact = false,
  reserveBottomTabBar = false,
  showMobileCanvasOverlay = false,
}: {
  compact?: boolean
  reserveBottomTabBar?: boolean
  showMobileCanvasOverlay?: boolean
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
  const { chatActive, apps } = useWorkspaceApps()
  const { sendChatMessage, reportContent, selectApp, startNewApp, showToast } =
    useWorkspaceActions()
  const listRef = useRef<VirtualListHandle>(null)
  const [showScrollBottom, setShowScrollBottom] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [reportedId, setReportedId] = useState<string | null>(null)
  const duoRightPad = useDuoRightPad(compact)

  const appMatchers = useMemo(
    () =>
      apps.map((app) => ({
        app,
        slugRe:
          app.slug.trim().length >= 3
            ? new RegExp(`\\b${escapeRe(app.slug.trim())}\\b`, 'i')
            : null,
        nameRe:
          app.name.trim().length >= 4
            ? new RegExp(`\\b${escapeRe(app.name.trim())}\\b`, 'i')
            : null,
      })),
    [apps],
  )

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

  const { startedAtById, workedSecondsById, hasWorkingAssistant, lastUserMsg } = useMemo(() => {
    const started = new Map<string, number>()
    const worked = new Map<string, number>()
    let working = false
    let lastUser: ChatMessageItem | null = null
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i]!
      if (msg.role === 'user') {
        lastUser = msg
        continue
      }
      if (msg.working) working = true
      const prev = i > 0 ? messages[i - 1] : null
      const start = prev?.role === 'user' ? prev.createdAt : msg.createdAt
      started.set(msg.id, start)
      if (!msg.working && msg.toolSteps.length > 0 && msg.completedAt && msg.completedAt > start) {
        const sec = Math.round((msg.completedAt - start) / 1000)
        if (sec >= 2 && sec <= 3600) worked.set(msg.id, sec)
      }
    }
    return {
      startedAtById: started,
      workedSecondsById: worked,
      hasWorkingAssistant: working,
      lastUserMsg: lastUser,
    }
  }, [messages])

  const handleContinueAfterGate = useCallback(() => {
    if (chatActive) return
    const text = lastUserMsg?.text.trim()
    void sendChatMessage(text ? `Continue building: ${text}` : 'Continue building')
  }, [chatActive, lastUserMsg, sendChatMessage])

  const lastMessageId = messages[messages.length - 1]?.id ?? null
  const wrapClass = cn(MSG_WRAP, compact ? 'max-w-full' : 'max-w-[720px]')

  const renderMessage = useCallback(
    (msg: ChatMessageItem) => {
      if (msg.role === 'user')
        return (
          <div className={wrapClass}>
            <UserMessageRow msg={msg} compact={compact} />
          </div>
        )
      const gate = parseChatGate(msg.text)
      if (gate.kind === 'billing' || gate.kind === 'connections') {
        return (
          <div className={wrapClass}>
            <article className="flex min-w-0 flex-col gap-2 self-stretch">
              {gate.kind === 'billing' ? (
                <ChatBillingCard
                  checkoutUrls={gate.checkoutUrls}
                  isLatest={msg.id === lastMessageId}
                  onAutoStart={handleContinueAfterGate}
                />
              ) : (
                <ChatConnectionsCard
                  isLatest={msg.id === lastMessageId}
                  reconnectProvider={gate.reconnectProvider}
                  onAutoStart={handleContinueAfterGate}
                />
              )}
            </article>
          </div>
        )
      }

      const showPostHogCard = gate.kind === 'posthog'
      const displayText = showPostHogCard ? stripPostHogGateMarker(msg.text) : msg.text
      const mentionedApp =
        !msg.working && msg.toolSteps.length > 0 && BUILD_RESULT_RE.test(displayText)
          ? (appMatchers.find(
              ({ slugRe, nameRe }) => slugRe?.test(displayText) || nameRe?.test(displayText),
            )?.app ?? null)
          : null
      const workedSec = workedSecondsById.get(msg.id)
      const isTouchMobile = platform === 'ios' || platform === 'android'
      const useContextMenu = (isTouchMobile || platform === 'macos') && !msg.working
      const isReported = reportedId === msg.id

      const articleNode = (
        <article data-ph-mask className="flex min-w-0 flex-col gap-2 self-stretch">
          {msg.working ? (
            <ActiveBuildDivider startedAt={startedAtById.get(msg.id) ?? msg.createdAt} />
          ) : workedSec ? (
            <StatusDivider>
              <span>Worked for {formatDuration(workedSec)}</span>
            </StatusDivider>
          ) : null}
          <ToolStepsDisclosure steps={msg.toolSteps} />
          {displayText ? (
            <div className="min-w-0 max-w-full wrap-anywhere text-[15px] leading-[1.6] text-ds-ink sm:text-sm">
              <MessageMarkdown text={displayText} streaming={msg.working} />
            </div>
          ) : null}
          {showPostHogCard && <ChatPostHogCard reconnect={gate.reconnectProvider === 'posthog'} />}
          {mentionedApp && (
            <MentionedAppCard app={mentionedApp} onOpen={() => selectApp(mentionedApp._id, true)} />
          )}
          {!msg.working && !isTouchMobile && (
            <div className="flex items-center gap-1 text-ds-ink-muted">
              <button
                type="button"
                className={MINI_BTN}
                aria-label="Copy response"
                onClick={() => void handleCopy(msg.id, displayText)}
              >
                <Glyph
                  name={copiedId === msg.id ? 'check' : 'copy'}
                  size={14}
                  color={copiedId === msg.id ? 'var(--ds-emerald)' : undefined}
                />
              </button>
              <button
                type="button"
                className={MINI_BTN}
                aria-label="Report response"
                disabled={isReported}
                onClick={() => void handleReport(msg.id, displayText)}
              >
                <Glyph name={isReported ? 'check' : 'flag'} size={13.5} />
              </button>
            </div>
          )}
        </article>
      )

      return (
        <div className={wrapClass}>
          {useContextMenu ? (
            <ContextMenu.Root>
              <ContextMenu.Trigger>{articleNode}</ContextMenu.Trigger>
              <ContextMenu.Popup className="z-[70] min-w-[200px] rounded-xl border border-ds-border-strong bg-ds-elevated p-1 shadow-ds-md">
                <ContextMenu.Item
                  className={MENU_ITEM}
                  onClick={() => void handleCopy(msg.id, displayText)}
                >
                  <ContextMenu.ItemIcon ios={{ name: 'doc.on.doc' }}>
                    <Glyph name="copy" size={14} />
                  </ContextMenu.ItemIcon>
                  Copy response
                </ContextMenu.Item>
                <ContextMenu.Item
                  className={MENU_ITEM}
                  disabled={isReported}
                  onClick={() => void handleReport(msg.id, displayText)}
                >
                  <ContextMenu.ItemIcon ios={{ name: 'flag' }}>
                    <Glyph name="flag" size={13.5} />
                  </ContextMenu.ItemIcon>
                  {isReported ? 'Reported' : 'Report response'}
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
      wrapClass,
    ],
  )

  const isFirstScreen = !chatLoading && messages.length === 0 && !chatActive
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
        <div
          className="flex min-h-0 w-full flex-1 flex-col items-center justify-center overflow-y-auto px-5 pt-7 pb-5 box-border"
          style={duoRightPad ? { paddingRight: duoRightPad } : undefined}
        >
          <div className="flex w-full max-w-[520px] flex-col items-center gap-5">
            <DisposablMark size={38} />
            <button
              type="button"
              className={cn(
                BTN,
                'min-h-11 rounded-full border-0 bg-ds-coral px-[22px] text-[14.5px] font-medium text-ds-accent-ink hover:bg-ds-accent-hover',
              )}
              aria-label="Create App"
              onClick={() => {
                hapticImpact('light')
                startNewApp()
              }}
            >
              <Glyph name="plus" size={16} />
              <span>Create App</span>
            </button>
          </div>
        </div>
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
              setShowScrollBottom((p) => (p === away ? p : away))
            }}
            prefetchItem={prefetchMessage}
            renderItem={renderMessage}
            header={
              hasMoreMessages ? (
                <div className="flex justify-center pt-0.5 pb-2.5">
                  <DsGlass interactive className="rounded-full">
                    <button
                      type="button"
                      className={cn(
                        BTN,
                        'min-h-11 gap-[7px] rounded-full border-0 bg-transparent px-3.5 text-[13px] font-semibold tabular-nums text-ds-ink sm:min-h-[38px]',
                      )}
                      aria-label="Load earlier messages"
                      disabled={loadingEarlier}
                      onClick={() => {
                        hapticSelection()
                        loadEarlierMessages()
                      }}
                    >
                      {loadingEarlier ? (
                        <DisposablInlineLoader />
                      ) : (
                        <Glyph name="history" size={14} />
                      )}
                      <span>
                        Load earlier messages
                        {remainingEarlierCount > 0 ? ` (${remainingEarlierCount})` : ''}
                      </span>
                    </button>
                  </DsGlass>
                </div>
              ) : null
            }
            footer={
              chatActive && !hasWorkingAssistant ? (
                <div className={wrapClass}>
                  <ActiveBuildDivider startedAt={lastUserMsg?.createdAt} />
                </div>
              ) : null
            }
            style={{ flex: 1, minHeight: 0, width: '100%' }}
            contentStyle={{
              padding: compact
                ? '16px 14px 18px'
                : platform === 'android'
                  ? '22px 16px 24px'
                  : '18px 16px 22px',
              ...(duoRightPad && { paddingRight: duoRightPad }),
              boxSizing: 'border-box',
            }}
          />
        </ScrollEdgeFade>
      )}
      <ChatComposer
        compact={compact}
        reserveBottomTabBar={reserveBottomTabBar}
        isFirstScreen={isFirstScreen}
        showScrollBottom={!isFirstScreen && showScrollBottom}
        showMobileCanvasOverlay={showMobileCanvasOverlay}
        onScrollBottom={handleScrollBottom}
        onFocusInput={() => !isFirstScreen && listRef.current?.scrollToEnd({ animated: true })}
      />
    </section>
  )
}
