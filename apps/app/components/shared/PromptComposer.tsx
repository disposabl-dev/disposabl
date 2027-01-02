import { platform } from 'one'
import { Button, TextArea } from 'one/ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { cn } from '@disposabl/kit/client/ui/utils'
import type { PendingAttachment } from '../../lib/attachments'
import { hapticImpact, hapticSelection, revokePreviewUri } from '../../lib/native'
import { STARTER_IDEAS } from '../../lib/starters'
import type { PlatformKey } from '../../lib/types'
import { joinSpeech, useDictation } from '../../lib/useDictation'
import { AttachTrigger } from '../chat/AttachTrigger'
import { DictationButton } from '../chat/DictationControls'
import { DisposablInlineLoader } from '../design/Brand'
import { Glyph } from '../design/Icons'
import { PLATFORM_LABELS, PlatformTargetsDropdown } from '../design/PlatformSelector'

const DEF_PLATS: PlatformKey[] = ['web', 'ios', 'android']
const BOX_L =
  'border-ds-border-strong px-4 pt-4 pb-3 shadow-ds-md transition-[border-color] duration-[140ms] ease-ds focus-within:border-[light-dark(rgba(16,26,50,0.28),rgba(248,245,239,0.28))] motion-reduce:transition-none'
const CHIP_L =
  'inline-flex min-h-11 sm:min-h-9 cursor-pointer items-center rounded-lg border-0 bg-transparent px-3 font-sans text-[13px] font-normal text-ds-ink-secondary transition-[background-color,color] duration-[140ms] ease-ds hover:bg-ds-hover hover:text-ds-ink motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const CHIP_S =
  'inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-transparent bg-secondary px-3 text-xs font-medium text-secondary-foreground hover:bg-accent sm:min-h-8'
const RM =
  'inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-black/72 p-0 text-white active:opacity-80'
const SEND =
  'inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 p-0 transition-colors active:opacity-80 disabled:cursor-default disabled:opacity-40 data-[disabled]:opacity-40 sm:h-[38px] sm:w-[38px]'
const SEND_OFF = 'bg-[light-dark(rgba(16,26,50,0.07),rgba(248,245,239,0.1))] text-ds-ink-muted'
const INPUT =
  'box-border w-full resize-none border-0 bg-transparent p-0 font-sans leading-normal text-ds-ink caret-ds-ink placeholder:text-ds-ink-muted focus:outline-none'

type Props = {
  ariaLabel: string
  sendLabel: string
  variant: 'landing' | 'sheet'
  sending?: boolean
  onError?: (msg: string) => void
  onEmptySubmit?: () => void
  onSubmit: (prompt: string, files: PendingAttachment[]) => Promise<boolean | void> | boolean | void
}

export function PromptComposer(p: Props) {
  const landing = p.variant === 'landing'
  const [prompt, setPrompt] = useState('')
  const [targets, setTargets] = useState<PlatformKey[]>(DEF_PLATS)
  const [files, setFiles] = useState<PendingAttachment[]>([])
  const filesRef = useRef<PendingAttachment[]>([])
  const transferredRef = useRef<Set<string>>(new Set())
  filesRef.current = files
  const voice = useDictation(setPrompt)

  useEffect(
    () => () => {
      for (const a of filesRef.current) {
        if (!transferredRef.current.has(a.id)) revokePreviewUri(a.uri)
      }
    },
    [],
  )
  useEffect(() => {
    if (voice.error && p.onError) {
      p.onError(voice.error)
      voice.dismiss()
    }
  }, [voice.error, voice.dismiss, p.onError])

  const onAdd = useCallback(
    (items: PendingAttachment[]) => setFiles((prev) => [...prev, ...items].slice(0, 5)),
    [],
  )
  const live = voice.phase === 'listening' ? joinSpeech(prompt, voice.transcript) : prompt
  const canSubmit = !p.sending && Boolean(live.trim() || files.length)

  const submit = async () => {
    if (p.sending) return
    const clean = joinSpeech(prompt, voice.flush()).trim()
    if (!clean && !files.length) return void p.onEmptySubmit?.()
    hapticImpact('medium')
    const skip = landing && targets.length === 3 && DEF_PLATS.every((k) => targets.includes(k))
    const platStr = targets.map((k) => PLATFORM_LABELS[k]).join(', ')
    const text = skip
      ? clean
      : clean
        ? `${clean}\n\nPlatforms: ${platStr}`
        : `Platforms: ${platStr}`
    const batch = files
    for (const a of batch) transferredRef.current.add(a.id)
    let ok = false
    try {
      ok = (await p.onSubmit(text, batch)) !== false
    } finally {
      if (!ok) {
        for (const a of batch) transferredRef.current.delete(a.id)
      }
    }
    if (ok) {
      setPrompt('')
      setFiles([])
    }
  }

  const onKey = (e: {
    key: string
    shiftKey?: boolean
    metaKey?: boolean
    ctrlKey?: boolean
    preventDefault: () => void
  }) => {
    if (
      e.key === 'Enter' &&
      (landing ? !e.shiftKey || e.metaKey || e.ctrlKey : Boolean(e.metaKey || e.ctrlKey))
    ) {
      e.preventDefault()
      void submit()
    }
  }

  return (
    <>
      <div
        className={cn(
          'flex flex-col gap-3 rounded-2xl border bg-ds-surface',
          landing ? BOX_L : 'border-ds-border p-4',
        )}
      >
        {files.length > 0 ? (
          <div
            data-ph-block=""
            data-ph-mask=""
            className={cn('flex flex-wrap gap-2', landing && 'pb-2')}
          >
            {files.map((a) => (
              <div
                key={a.id}
                data-ph-block=""
                data-ph-mask=""
                className={cn(
                  'relative inline-flex items-center gap-1.5 rounded-xl border border-ds-border bg-ds-surface-2',
                  a.kind === 'image' ? 'p-0' : 'px-2.5 py-1.5',
                )}
              >
                {a.kind === 'image' ? (
                  <img
                    src={a.uri}
                    alt={a.filename}
                    className="h-[50px] w-[50px] rounded-[11px] object-cover"
                  />
                ) : (
                  <>
                    <Glyph name="attach" size={14} />
                    <span className="max-w-[120px] min-w-0 truncate text-xs">{a.filename}</span>
                  </>
                )}
                <Button
                  aria-label={`Remove ${a.filename}`}
                  className={cn(RM, a.kind === 'image' && 'absolute -top-[5px] -end-[5px]')}
                  onClick={() => {
                    revokePreviewUri(a.uri)
                    setFiles((prev) => prev.filter((x) => x.id !== a.id))
                  }}
                >
                  <Glyph name="close" size={12} />
                </Button>
              </div>
            ))}
          </div>
        ) : null}

        <TextArea
          aria-label={p.ariaLabel}
          placeholder={
            voice.phase === 'listening' ? 'Listening…' : 'Describe what you want to build'
          }
          value={live}
          onValueChange={setPrompt}
          onKeyDown={landing || platform === 'web' || platform === 'macos' ? onKey : undefined}
          className={cn(
            INPUT,
            landing
              ? 'max-h-[180px] min-h-16 text-base'
              : 'max-h-[220px] min-h-[120px] text-base sm:text-[15px]',
          )}
        />

        <div className="flex flex-row flex-wrap items-center justify-between gap-2.5">
          <AttachTrigger
            count={files.length}
            disabled={p.sending}
            onAdd={onAdd}
            onError={(m) => p.onError?.(m)}
          />
          <div className="inline-flex items-center gap-2">
            <PlatformTargetsDropdown value={targets} onChange={setTargets} align="end" />
            <DictationButton
              phase={voice.phase}
              disabled={p.sending}
              quietActive={canSubmit}
              size={38}
              onPress={() => void voice.toggle()}
            />
            <Button
              aria-label={p.sendLabel}
              disabled={!landing && !canSubmit}
              onClick={() => void submit()}
              className={cn(SEND, canSubmit ? 'bg-ds-accent text-ds-accent-ink' : SEND_OFF)}
            >
              {p.sending ? <DisposablInlineLoader /> : <Glyph name="send" size={15.5} />}
            </Button>
          </div>
        </div>
      </div>

      <div
        className={
          landing
            ? 'flex flex-row flex-wrap items-center justify-center gap-x-2 gap-y-1'
            : 'flex flex-wrap gap-2'
        }
        role={landing ? 'group' : undefined}
        aria-label={landing ? 'Starter prompts' : undefined}
      >
        {STARTER_IDEAS.map((idea) => (
          <Button
            key={idea.id}
            className={landing ? CHIP_L : CHIP_S}
            onClick={() => {
              if (!landing) hapticSelection()
              setPrompt(idea.prompt)
            }}
          >
            {!landing ? <Glyph name={idea.icon} size={14} /> : null}
            {idea.label}
          </Button>
        ))}
      </div>
    </>
  )
}
