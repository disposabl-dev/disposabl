import { Popover } from 'one/ui'
import { useState } from 'react'
import { PLATFORM_DISPLAY_NAMES } from '../../lib/appDistribution'
import { hapticSelection } from '../../lib/native'
import type { AppDeployment, PlatformKey } from '../../lib/types'
import { cn } from '@disposabl/kit/client/ui/utils'
import { DisposablInlineLoader } from '../design/Brand'
import { Glyph, PlatformIcon, PlatformStatusGlyph } from '../design/Icons'

const CHIP_BTN_CLASS =
  'relative inline-flex h-10 w-10 min-h-10 min-w-10 sm:h-8 sm:w-8 sm:min-h-8 sm:min-w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent text-ds-ink-secondary select-none transition-colors duration-[140ms] ease-ds hover:bg-ds-hover hover:text-ds-ink active:opacity-80 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'

/**
 * Interactive platform badge with zero sub-icon clutter on ready builds.
 * - Ready: pure icon button; click/tap opens link or install flow directly.
 * - Loading / Pending or Error: click/tap opens a crisp Popover with status and "Fix in Chat".
 */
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
  const status = deployment?.status
  const isPending = status === 'building' || status === 'pending'
  const isError = status === 'error' || status === 'failed'

  if (!isPending && !isError) {
    return (
      <button
        type="button"
        className={CHIP_BTN_CLASS}
        aria-label={ariaLabel}
        onClick={onReadyPress}
      >
        <PlatformStatusGlyph platform={platform} status={status} size={size} />
      </button>
    )
  }

  const label = PLATFORM_DISPLAY_NAMES[platform] ?? platform

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (next) hapticSelection()
        setOpen(next)
      }}
    >
      <Popover.Trigger
        className={CHIP_BTN_CLASS}
        aria-label={ariaLabel}
        onClick={() => {
          hapticSelection()
          setOpen((v) => !v)
        }}
      >
        <PlatformStatusGlyph platform={platform} status={status} size={size} />
      </Popover.Trigger>
      {open ? (
        <Popover.Viewport>
          <Popover.Popup
            side="top"
            align="end"
            sideOffset={8}
            className={cn(
              'z-[75] flex w-[248px] max-w-[calc(100vw-32px)] flex-col gap-2 rounded-[14px] border bg-ds-elevated px-[13px] py-[11px] shadow-ds-md',
              isError
                ? 'border-[light-dark(rgba(185,28,46,0.28),rgba(255,107,122,0.34))]'
                : 'border-ds-border-strong',
            )}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-[7px]">
                <PlatformIcon platform={platform} size={14} />
                {isPending ? (
                  <DisposablInlineLoader />
                ) : (
                  <Glyph name="alert" size={14} color="var(--ds-error)" />
                )}
                <span
                  className={cn(
                    'text-[13px] font-semibold',
                    isError ? 'text-ds-error' : 'text-ds-ink',
                  )}
                >
                  {label} · {isPending ? (status === 'pending' ? 'Pending' : 'Building') : 'Failed'}
                </span>
              </div>
              <Popover.Close
                className="inline-flex h-6 w-6 min-h-6 min-w-6 shrink-0 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent text-ds-ink-secondary hover:bg-ds-hover hover:text-ds-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
                aria-label="Close status"
              >
                <Glyph name="close" size={12.5} />
              </Popover.Close>
            </div>

            <p className="m-0 wrap-anywhere text-[12.5px] leading-[1.45] text-ds-ink-secondary">
              {isPending
                ? 'Build in progress. Link updates automatically when ready.'
                : deployment?.errorMessage || 'Build failed. Open Chat to inspect logs and fix.'}
            </p>

            {isError && deployment && onFixError ? (
              <div className="flex justify-end pt-0.5">
                <Popover.Close
                  className="inline-flex min-h-11 sm:min-h-8 cursor-pointer items-center justify-center rounded-lg border-0 bg-ds-inverse px-3 text-xs font-medium text-ds-inverse-ink hover:opacity-90 active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
                  onClick={() => onFixError(deployment)}
                >
                  <span>Fix in Chat</span>
                </Popover.Close>
              </div>
            ) : null}
          </Popover.Popup>
        </Popover.Viewport>
      ) : null}
    </Popover.Root>
  )
}
