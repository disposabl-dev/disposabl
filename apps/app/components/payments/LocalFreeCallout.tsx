import { Button, buttonVariants } from '@disposabl/kit/client/ui'
import { cn } from '@disposabl/kit/client/ui/utils'
import { platform } from 'one'
import { useCallback, useEffect, useRef, useState } from 'react'
import { copyText, hapticSelection, openExternalUrl } from '../../lib/native'
import { Glyph } from '../design/Icons'

export const LOCAL_DEV_PROMPT = 'Follow https://disposabl.dev/start'
export const LOCAL_DEV_GUIDE_PATH = '/start'
export const LOCAL_DEV_GUIDE_URL = 'https://disposabl.dev/start'

export type CopyPromptState = 'idle' | 'copied' | 'failed'

export function useCopyLocalPrompt() {
  const [copyState, setCopyState] = useState<CopyPromptState>('idle')
  const mountedRef = useRef(true)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (timerRef.current !== undefined) clearTimeout(timerRef.current)
    }
  }, [])

  const copyPrompt = useCallback(() => {
    void copyText(LOCAL_DEV_PROMPT)
      .catch(() => false)
      .then((ok) => {
        if (!mountedRef.current) return
        if (ok) hapticSelection()
        setCopyState(ok ? 'copied' : 'failed')
        if (timerRef.current !== undefined) clearTimeout(timerRef.current)
        timerRef.current = setTimeout(
          () => {
            if (mountedRef.current) setCopyState('idle')
          },
          ok ? 1800 : 2800,
        )
      })
  }, [])

  return { copyState, copyPrompt }
}

export function LocalFreeCallout({
  variant = 'embedded',
  className,
}: {
  variant?: 'embedded' | 'bordered'
  className?: string
}) {
  const { copyState, copyPrompt } = useCopyLocalPrompt()
  const copyLabel =
    copyState === 'copied' ? 'Copied' : copyState === 'failed' ? 'Copy failed' : 'Copy prompt'

  return (
    <section
      aria-label="Free local development"
      className={cn(
        'flex w-full min-w-0 flex-col gap-3 rounded-xl p-4',
        variant === 'bordered' ? 'border border-ds-border bg-ds-surface-2' : 'bg-muted/40',
        className,
      )}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex min-w-0 items-center gap-2">
          <Glyph name="terminal" size={16} color="var(--muted-foreground)" />
          <strong className="text-sm font-semibold text-foreground wrap-anywhere">
            Free — Local development
          </strong>
        </div>
        <span className="shrink-0 text-sm font-semibold text-foreground tabular-nums whitespace-nowrap">
          $0
        </span>
      </div>

      <p className="m-0 text-xs leading-relaxed text-muted-foreground">
        Build locally at no cost with Claude Code, Codex, Cursor, or Antigravity.
      </p>

      <div className="min-w-0 rounded-lg border border-border bg-card px-3 py-2 font-mono text-xs leading-relaxed text-foreground wrap-anywhere select-all">
        {LOCAL_DEV_PROMPT}
      </div>

      {copyState === 'failed' ? (
        <p
          role={platform === 'web' ? undefined : 'status'}
          className="m-0 text-xs leading-snug text-destructive"
        >
          Couldn’t copy automatically. Select the prompt above to copy.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          className="min-h-12 flex-1 gap-1.5 sm:min-h-11"
          aria-label={
            copyState === 'copied'
              ? 'Copied local development prompt'
              : copyState === 'failed'
                ? 'Copy failed — select prompt manually'
                : 'Copy local development prompt'
          }
          onClick={copyPrompt}
        >
          <Glyph
            name={copyState === 'copied' ? 'check' : copyState === 'failed' ? 'alert' : 'copy'}
            size={14}
          />
          <span>{copyLabel}</span>
        </Button>

        {platform === 'web' ? (
          <a
            href={LOCAL_DEV_GUIDE_PATH}
            className={cn(
              buttonVariants({ variant: 'ghost', size: 'sm' }),
              'min-h-12 shrink-0 gap-1.5 no-underline sm:min-h-11',
            )}
          >
            <span>Setup guide</span>
          </a>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="min-h-12 shrink-0 gap-1.5 sm:min-h-11"
            onClick={() => void openExternalUrl(LOCAL_DEV_GUIDE_URL)}
          >
            <span>Setup guide</span>
            <Glyph name="external" size={13} />
          </Button>
        )}

        {platform === 'web' ? (
          <span className="sr-only" role="status" aria-live="polite">
            {copyState === 'copied'
              ? 'Prompt copied to clipboard'
              : copyState === 'failed'
                ? 'Copy failed. Select the prompt text above to copy manually.'
                : ''}
          </span>
        ) : null}
      </div>
    </section>
  )
}

export default LocalFreeCallout
