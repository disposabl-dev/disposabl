import { One } from 'one'
import { Button as OneButton } from 'one/ui'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
} from 'react'
import { cn, partClassName } from '../../lib/utils'
import { buttonVariants, type ButtonSize, type ButtonVariant } from './button'

function holdDurationClass(durationMs: number): string {
  if (durationMs <= 700) return 'data-[holding]:duration-[600ms]'
  if (durationMs <= 900) return 'data-[holding]:duration-[800ms]'
  if (durationMs <= 1100) return 'data-[holding]:duration-1000'
  if (durationMs <= 1350) return 'data-[holding]:duration-[1200ms]'
  if (durationMs <= 1750) return 'data-[holding]:duration-[1500ms]'
  return 'data-[holding]:duration-[2000ms]'
}

type OneButtonProps = ComponentProps<typeof OneButton>
type ButtonPointerEvent = Parameters<NonNullable<OneButtonProps['onPointerDown']>>[0]
type ButtonKeyboardEvent = Parameters<NonNullable<OneButtonProps['onKeyDown']>>[0]
type ButtonBlurEvent = Parameters<NonNullable<OneButtonProps['onBlur']>>[0]

export type HoldButtonProps = Omit<OneButtonProps, 'size' | 'onClick'> & {
  /** Action invoked once the user holds the button for the full duration. */
  onConfirm: () => void | Promise<void>
  /** Required hold duration in milliseconds (defaults to 1200ms). */
  durationMs?: number
  /** Optional text shown while the user is holding. */
  holdingLabel?: string
  /** Optional text shown briefly after confirmation fires. */
  confirmedLabel?: string
  variant?: ButtonVariant
  size?: ButtonSize
}

export function HoldButton({
  onConfirm,
  durationMs = 1200,
  holdingLabel,
  confirmedLabel,
  variant = 'destructive',
  size = 'default',
  className,
  children,
  disabled,
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: HoldButtonProps) {
  const [holding, setHolding] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [pending, setPending] = useState(false)
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearTimers = useCallback(() => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
    if (resetTimerRef.current) {
      clearTimeout(resetTimerRef.current)
      resetTimerRef.current = null
    }
  }, [])

  useEffect(() => clearTimers, [clearTimers])

  const cancelHold = useCallback(() => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
    setHolding(false)
  }, [])

  const startHold = useCallback(() => {
    if (disabled || pending || holdTimerRef.current) return
    setConfirmed(false)
    setHolding(true)
    try {
      One.Haptics.impact('light')
    } catch {
      // Haptics are unavailable on web/desktop targets.
    }
    holdTimerRef.current = setTimeout(() => {
      holdTimerRef.current = null
      setHolding(false)
      setConfirmed(true)
      try {
        One.Haptics.notification('warning')
      } catch {
        // Haptics are unavailable on web/desktop targets.
      }
      const result = onConfirm()
      if (result && typeof (result as Promise<void>).then === 'function') {
        setPending(true)
        void (result as Promise<void>).finally(() => {
          setPending(false)
        })
      }
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current)
      resetTimerRef.current = setTimeout(() => {
        setConfirmed(false)
        resetTimerRef.current = null
      }, 1400)
    }, durationMs)
  }, [disabled, durationMs, onConfirm, pending])

  function handlePointerDown(event: ButtonPointerEvent) {
    onPointerDown?.(event)
    if (event.defaultPrevented || ('button' in event && event.button !== 0)) return
    startHold()
  }

  function handlePointerEnd(
    handler: OneButtonProps['onPointerUp'],
    event: ButtonPointerEvent,
  ) {
    handler?.(event)
    cancelHold()
  }

  function handleKeyDown(event: ButtonKeyboardEvent) {
    onKeyDown?.(event)
    if (event.defaultPrevented) return
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault()
      if (!event.repeat) startHold()
    }
  }

  function handleKeyUp(event: ButtonKeyboardEvent) {
    onKeyUp?.(event)
    if (event.key === ' ' || event.key === 'Enter') {
      cancelHold()
    }
  }

  function handleBlur(event: ButtonBlurEvent) {
    onBlur?.(event)
    cancelHold()
  }

  const label =
    confirmed && confirmedLabel
      ? confirmedLabel
      : holding && holdingLabel
        ? holdingLabel
        : children

  return (
    <OneButton
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      data-holding={holding ? '' : undefined}
      data-confirmed={confirmed ? '' : undefined}
      onPointerDown={handlePointerDown}
      onPointerUp={(e) => handlePointerEnd(onPointerUp, e)}
      onPointerLeave={(e) => handlePointerEnd(onPointerLeave, e)}
      onPointerCancel={(e) => handlePointerEnd(onPointerCancel, e)}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onBlur={handleBlur}
      className={partClassName(
        cn(
          buttonVariants({ variant, size }),
          'relative overflow-hidden touch-none',
          confirmed && 'animate-pulse-confirm',
        ),
        className,
      )}
      {...props}
    >
      <span
        aria-hidden="true"
        data-holding={holding ? '' : undefined}
        className={cn(
          'pointer-events-none absolute inset-0 origin-left scale-x-0 bg-current/20 transition-transform duration-150 ease-out data-[holding]:scale-x-100 data-[holding]:ease-linear',
          holdDurationClass(durationMs),
        )}
      />
      <span className="relative z-10 inline-flex items-center gap-2">{label}</span>
    </OneButton>
  )
}
