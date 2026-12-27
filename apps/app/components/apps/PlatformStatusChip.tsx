import { Popover } from 'one/ui'
import { useState } from 'react'
import { cn } from '@disposabl/kit/client/ui/utils'
import { PLATFORM_DISPLAY_NAMES } from '../../lib/appDistribution'
import { hapticSelection } from '../../lib/native'
import type { AppDeployment, PlatformKey } from '../../lib/types'
import { DisposablInlineLoader } from '../design/Brand'
import { Glyph, PlatformIcon, PlatformStatusGlyph } from '../design/Icons'

const CHIP =
  'relative inline-flex h-10 w-10 min-h-10 min-w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent text-ds-ink-secondary select-none transition-colors duration-[140ms] ease-ds hover:bg-ds-hover hover:text-ds-ink active:opacity-80 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus sm:h-8 sm:w-8 sm:min-h-8 sm:min-w-8'

export function PlatformStatusChip({
  platform,
  deployment,
  ariaLabel,
  size = 24,
  onReadyPress,
  onFixError,
}: {
  platform: PlatformKey
  deployment?: AppDeployment
  ariaLabel: string
  size?: number
  onReadyPress: () => void
  onFixError?: (dep: AppDeployment) => void
}) {
  const [open, setOpen] = useState(false)
  const st = deployment?.status
  const pending = st === 'building' || st === 'pending'
  const err = st === 'error' || st === 'failed'
  const glyph = <PlatformStatusGlyph platform={platform} status={st} size={size} />

  if (!pending && !err)
    return (
      <button type="button" className={CHIP} aria-label={ariaLabel} onClick={onReadyPress}>
        {glyph}
      </button>
    )

  return (
    <Popover.Root
      open={open}
      onOpenChange={(n) => {
        if (n) hapticSelection()
        setOpen(n)
      }}
    >
      <Popover.Trigger
        className={CHIP}
        aria-label={ariaLabel}
        onClick={() => {
          hapticSelection()
          setOpen((v) => !v)
        }}
      >
        {glyph}
      </Popover.Trigger>
      {open ? (
        <Popover.Viewport>
          <Popover.Popup
            side="top"
            align="end"
            sideOffset={8}
            className={cn(
              'z-[75] flex w-[248px] max-w-[calc(100vw-32px)] flex-col gap-2 rounded-[14px] border bg-ds-elevated px-[13px] py-[11px] shadow-ds-md',
              err
                ? 'border-[light-dark(rgba(185,28,46,0.28),rgba(255,107,122,0.34))]'
                : 'border-ds-border-strong',
            )}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-[7px]">
                <PlatformIcon platform={platform} size={14} />
                {pending ? (
                  <DisposablInlineLoader />
                ) : (
                  <Glyph name="alert" size={14} color="var(--ds-error)" />
                )}
                <span
                  className={cn('text-[13px] font-semibold', err ? 'text-ds-error' : 'text-ds-ink')}
                >
                  {PLATFORM_DISPLAY_NAMES[platform] ?? platform} ·{' '}
                  {pending ? (st === 'pending' ? 'Pending' : 'Building') : 'Failed'}
                </span>
              </div>
              <Popover.Close
                className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent text-ds-ink-secondary hover:bg-ds-hover hover:text-ds-ink"
                aria-label="Close status"
              >
                <Glyph name="close" size={12.5} />
              </Popover.Close>
            </div>
            <p className="m-0 wrap-anywhere text-[12.5px] leading-[1.45] text-ds-ink-secondary">
              {pending
                ? 'Build in progress. Link updates automatically when ready.'
                : deployment?.errorMessage || 'Build failed. Open Chat to inspect logs and fix.'}
            </p>
            {err && deployment && onFixError ? (
              <div className="flex justify-end pt-0.5">
                <Popover.Close
                  className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-lg border-0 bg-ds-inverse px-3 text-xs font-medium text-ds-inverse-ink hover:opacity-90 active:opacity-80 sm:min-h-8"
                  onClick={() => onFixError(deployment)}
                >
                  Fix in Chat
                </Popover.Close>
              </div>
            ) : null}
          </Popover.Popup>
        </Popover.Viewport>
      ) : null}
    </Popover.Root>
  )
}
