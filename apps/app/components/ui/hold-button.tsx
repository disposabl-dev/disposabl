import { One } from 'one'
import { Button as OneButton } from 'one/ui'
import { useCallback, useEffect, useRef, useState, type ComponentProps } from 'react'
import { cn, partClassName } from '../../lib/utils'
import { buttonVariants, type ButtonSize, type ButtonVariant } from './button'

const HOLD_DURATION_CLASSES = {
  600: 'data-[holding]:duration-[600ms]',
  800: 'data-[holding]:duration-[800ms]',
  1000: 'data-[holding]:duration-1000',
  1200: 'data-[holding]:duration-[1200ms]',
  1500: 'data-[holding]:duration-[1500ms]',
  2000: 'data-[holding]:duration-[2000ms]',
} as const

export type HoldDurationMs = keyof typeof HOLD_DURATION_CLASSES

const SUPPORTED_HOLD_DURATIONS: readonly HoldDurationMs[] = [600, 800, 1000, 1200, 1500, 2000]

function resolveHoldDuration(durationMs: HoldDurationMs): HoldDurationMs {
  if (durationMs in HOLD_DURATION_CLASSES) return durationMs
  return SUPPORTED_HOLD_DURATIONS.reduce((closest, candidate) =>
    Math.abs(candidate - durationMs) < Math.abs(closest - durationMs) ? candidate : closest,
  )
}

type OneButtonProps = ComponentProps<typeof OneButton>
type ButtonPointerEvent = Parameters<NonNullable<OneButtonProps['onPointerDown']>>[0]
type ButtonKeyboardEvent = Parameters<NonNullable<OneButtonProps['onKeyDown']>>[0]
type ButtonBlurEvent = Parameters<NonNullable<OneButtonProps['onBlur']>>[0]

export type HoldButtonProps = Omit<OneButtonProps, 'size' | 'onClick'> & {
  /** Action invoked once the user holds the button for the full duration. */
  onConfirm: () => void | Promise<void>
  /** Optional callback invoked if `onConfirm` throws or returns a rejected promise. */
  onError?: (error: unknown) => void
  /** Required hold duration in milliseconds (defaults to 1200ms). */
  durationMs?: HoldDurationMs
  /** Optional text shown while the user is holding. */
  holdingLabel?: string
  /** Optional text shown briefly after confirmation fires. */
  confirmedLabel?: string
  variant?: ButtonVariant
  size?: ButtonSize
}

export function HoldButton({
  onConfirm,
  onError,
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
  const mountedRef = useRef(true)
  const disabledRef = useRef(Boolean(disabled))
  const resolvedDurationMs = resolveHoldDuration(durationMs)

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

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearTimers()
    }
  }, [clearTimers])

  const cancelHold = useCallback(() => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
    setHolding(false)
  }, [])

  useEffect(() => {
    disabledRef.current = Boolean(disabled)
    if (disabled) cancelHold()
  }, [disabled, cancelHold])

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
      if (!mountedRef.current || disabledRef.current) return
      setHolding(false)
      try {
        One.Haptics.notification('warning')
      } catch {
        // Haptics are unavailable on web/desktop targets.
      }
      void (async () => {
        try {
          const result = onConfirm()
          if (result && typeof (result as Promise<void>).then === 'function') {
            if (mountedRef.current) setPending(true)
            await result
            if (mountedRef.current) setPending(false)
          }
          if (!mountedRef.current) return
          setConfirmed(true)
          if (resetTimerRef.current) clearTimeout(resetTimerRef.current)
          resetTimerRef.current = setTimeout(() => {
            if (mountedRef.current) setConfirmed(false)
            resetTimerRef.current = null
          }, 1400)
        } catch (error) {
          if (resetTimerRef.current) {
            clearTimeout(resetTimerRef.current)
            resetTimerRef.current = null
          }
          if (mountedRef.current) {
            setPending(false)
            setConfirmed(false)
          }
          try {
            One.Haptics.notification('error')
          } catch {
            // Haptics are unavailable on web/desktop targets.
          }
          onError?.(error)
        }
      })()
    }, resolvedDurationMs)
  }, [disabled, onConfirm, onError, pending, resolvedDurationMs])

  function handlePointerDown(event: ButtonPointerEvent) {
    onPointerDown?.(event)
    if (event.defaultPrevented || ('button' in event && event.button !== 0)) return
    startHold()
  }

  function handlePointerEnd(handler: OneButtonProps['onPointerUp'], event: ButtonPointerEvent) {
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
    confirmed && confirmedLabel ? confirmedLabel : holding && holdingLabel ? holdingLabel : children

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
          'group/hold relative overflow-hidden touch-none motion-reduce:data-[holding]:ring-2 motion-reduce:data-[holding]:ring-ring motion-reduce:data-[holding]:ring-offset-2 motion-reduce:data-[holding]:ring-offset-background',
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
          'pointer-events-none absolute inset-0 origin-left scale-x-0 bg-current/20 transition-transform duration-150 ease-out data-[holding]:scale-x-100 data-[holding]:ease-linear motion-reduce:scale-x-100 motion-reduce:opacity-0 motion-reduce:transition-none motion-reduce:data-[holding]:opacity-100',
          HOLD_DURATION_CLASSES[resolvedDurationMs],
        )}
      />
      <span className="relative z-10 inline-flex items-center gap-2 transition-transform duration-150 ease-out group-data-[holding]/hold:scale-[0.97] motion-reduce:transition-none motion-reduce:group-data-[holding]/hold:scale-100">
        {label}
      </span>
    </OneButton>
  )
}
