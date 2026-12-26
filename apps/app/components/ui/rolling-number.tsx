import { useEffect, useState } from 'react'
import { cn, type HostProps } from '../../lib/utils'

export type RollDirection = 'up' | 'down' | null

export type RollState = {
  prev: number
  direction: RollDirection
  tick: number
}

export function nextRollState(state: RollState, value: number): RollState {
  if (Object.is(state.prev, value)) return state
  const direction: RollDirection =
    Number.isFinite(state.prev) && Number.isFinite(value)
      ? value > state.prev
        ? 'up'
        : 'down'
      : null
  return {
    prev: value,
    direction,
    tick: direction ? state.tick + 1 : state.tick,
  }
}

export type RollingNumberProps = Omit<HostProps<'span'>, 'children'> & {
  /** Numeric value to display and roll smoothly when updated. */
  value: number
  /** Optional custom formatter (e.g. `Intl.NumberFormat`). */
  format?: (value: number) => string
  /** Optional prefix rendered before the formatted digits (e.g. `$`). */
  prefix?: string
  /** Optional suffix rendered after the formatted digits (e.g. `/mo`). */
  suffix?: string
}

/**
 * Directional odometer counter for live KPIs, totals, timers, and scores.
 * Derives roll direction during render (no post-paint flicker), uses `tabular-nums`
 * for steady width, and clips overflow only during the brief roll transition so
 * 200% Dynamic Type never clips at rest.
 */
export function RollingNumber({
  value,
  format,
  prefix,
  suffix,
  className,
  ...props
}: RollingNumberProps) {
  const [roll, setRoll] = useState<RollState>(() => ({ prev: value, direction: null, tick: 0 }))

  let activeRoll = roll
  if (!Object.is(roll.prev, value)) {
    activeRoll = nextRollState(roll, value)
    setRoll(activeRoll)
  }

  useEffect(() => {
    if (!activeRoll.direction) return
    const timer = setTimeout(() => {
      setRoll((current) => (current.direction ? { ...current, direction: null } : current))
    }, 220)
    return () => clearTimeout(timer)
  }, [activeRoll.tick, activeRoll.direction])

  const formatted = format ? format(value) : String(value)

  return (
    <span
      className={cn(
        'inline-flex items-baseline tabular-nums',
        activeRoll.direction && 'overflow-hidden',
        className,
      )}
      {...props}
    >
      {prefix ? <span className="whitespace-pre">{prefix}</span> : null}
      <span
        key={activeRoll.tick}
        className={cn(
          'inline-block',
          activeRoll.direction === 'up' && 'animate-digit-roll-up',
          activeRoll.direction === 'down' && 'animate-digit-roll-down',
        )}
      >
        {formatted}
      </span>
      {suffix ? <span className="whitespace-pre">{suffix}</span> : null}
    </span>
  )
}
