import { Button as OneButton, type DateField as OneDateField } from 'one/ui'
import { useEffect, useState, type ComponentProps } from 'react'
import { cn } from '../../lib/utils'
import { Button } from './button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from './dialog'

export type DateFieldProps = ComponentProps<typeof OneDateField>

const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as const

function isValidDate(date: Date | null | undefined): date is Date {
  return Boolean(date && !Number.isNaN(date.getTime()))
}

function toValidDate(date: Date | null | undefined): Date | null {
  return isValidDate(date) ? date : null
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

function timeOfDayMs(date: Date): number {
  return (
    ((date.getHours() * 60 + date.getMinutes()) * 60 + date.getSeconds()) * 1000 +
    date.getMilliseconds()
  )
}

export function isDateWithinRange(
  date: Date | null | undefined,
  type: DateFieldProps['type'] = 'date',
  min?: Date,
  max?: Date,
): boolean {
  if (!isValidDate(date)) return false
  const hasMin = isValidDate(min)
  const hasMax = isValidDate(max)

  if (type === 'date') {
    const day = startOfDay(date)
    const lo = hasMin ? startOfDay(min) : null
    const hi = hasMax ? startOfDay(max) : null
    if (lo !== null && hi !== null && lo > hi) return false
    if (lo !== null && day < lo) return false
    if (hi !== null && day > hi) return false
    return true
  }

  if (type === 'time') {
    const ms = timeOfDayMs(date)
    const lo = hasMin ? timeOfDayMs(min) : null
    const hi = hasMax ? timeOfDayMs(max) : null
    if (lo !== null && hi !== null && lo > hi) return false
    if (lo !== null && ms < lo) return false
    if (hi !== null && ms > hi) return false
    return true
  }

  const ts = date.getTime()
  const lo = hasMin ? min.getTime() : null
  const hi = hasMax ? max.getTime() : null
  if (lo !== null && hi !== null && lo > hi) return false
  if (lo !== null && ts < lo) return false
  if (hi !== null && ts > hi) return false
  return true
}

export function clampDateToRange(
  date: Date,
  type: DateFieldProps['type'] = 'date',
  min?: Date,
  max?: Date,
): Date {
  const base = isValidDate(date) ? new Date(date.getTime()) : new Date()
  const hasMin = isValidDate(min)
  const hasMax = isValidDate(max)

  if (type === 'date') {
    const day = startOfDay(base)
    const lo = hasMin ? startOfDay(min) : null
    const hi = hasMax ? startOfDay(max) : null
    if (lo !== null && hi !== null && lo > hi) return base
    if (lo !== null && day < lo) {
      return new Date(
        min!.getFullYear(),
        min!.getMonth(),
        min!.getDate(),
        base.getHours(),
        base.getMinutes(),
        base.getSeconds(),
        base.getMilliseconds(),
      )
    }
    if (hi !== null && day > hi) {
      return new Date(
        max!.getFullYear(),
        max!.getMonth(),
        max!.getDate(),
        base.getHours(),
        base.getMinutes(),
        base.getSeconds(),
        base.getMilliseconds(),
      )
    }
    return base
  }

  if (type === 'time') {
    const ms = timeOfDayMs(base)
    const lo = hasMin ? timeOfDayMs(min) : null
    const hi = hasMax ? timeOfDayMs(max) : null
    if (lo !== null && hi !== null && lo > hi) return base
    if (lo !== null && ms < lo) {
      return new Date(
        base.getFullYear(),
        base.getMonth(),
        base.getDate(),
        min!.getHours(),
        min!.getMinutes(),
        min!.getSeconds(),
        min!.getMilliseconds(),
      )
    }
    if (hi !== null && ms > hi) {
      return new Date(
        base.getFullYear(),
        base.getMonth(),
        base.getDate(),
        max!.getHours(),
        max!.getMinutes(),
        max!.getSeconds(),
        max!.getMilliseconds(),
      )
    }
    return base
  }

  const ts = base.getTime()
  const lo = hasMin ? min.getTime() : null
  const hi = hasMax ? max.getTime() : null
  if (lo !== null && hi !== null && lo > hi) return base
  if (lo !== null && ts < lo) return new Date(lo)
  if (hi !== null && ts > hi) return new Date(hi)
  return base
}

export function stepTimeField(prev: Date, field: 'hour' | 'minute', delta: number): Date {
  const next = new Date(prev.getTime())
  if (field === 'hour') {
    const target = (prev.getHours() + delta + 24) % 24
    next.setHours(target)
    if (delta < 0 && next.getHours() === prev.getHours()) {
      next.setHours((target + delta + 24) % 24)
    }
  } else {
    next.setMinutes((prev.getMinutes() + delta + 60) % 60)
  }
  next.setSeconds(0, 0)
  return next
}

function isDayDisabled(year: number, month: number, day: number, min?: Date, max?: Date): boolean {
  const ts = new Date(year, month, day).getTime()
  const lo = isValidDate(min) ? startOfDay(min) : null
  const hi = isValidDate(max) ? startOfDay(max) : null
  if (lo !== null && hi !== null && lo > hi) return true
  if (lo !== null && ts < lo) return true
  if (hi !== null && ts > hi) return true
  return false
}

function formatDisplay(date: Date | null, type: DateFieldProps['type']): string {
  if (!date || Number.isNaN(date.getTime())) {
    if (type === 'time') return 'Select time'
    if (type === 'datetime-local') return 'Select date & time'
    return 'Select date'
  }
  if (type === 'time') {
    return new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(date)
  }
  if (type === 'datetime-local') {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
      date,
    )
  }
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date)
}

function formatMonthYear(year: number, month: number): string {
  return new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(
    new Date(year, month, 1),
  )
}

function formatFullDateLabel(year: number, month: number, day: number): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'full' }).format(
    new Date(year, month, day),
  )
}

export function DateField({
  type = 'date',
  value,
  defaultValue = null,
  onValueChange,
  min,
  max,
  disabled,
  readOnly,
  required,
  className,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  'aria-readonly': ariaReadOnly,
  'aria-required': ariaRequired,
  'data-testid': testId,
  id,
}: DateFieldProps) {
  const [uncontrolled, setUncontrolled] = useState<Date | null>(() => toValidDate(defaultValue))
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Date>(
    () => toValidDate(value) ?? toValidDate(defaultValue) ?? new Date(),
  )
  const [viewYear, setViewYear] = useState(() => draft.getFullYear())
  const [viewMonth, setViewMonth] = useState(() => draft.getMonth())

  useEffect(() => {
    if (disabled || readOnly) setOpen(false)
  }, [disabled, readOnly])

  const current = value !== undefined ? value : uncontrolled
  const hasValidCurrent = isValidDate(current)
  const dialogOpen = open && !disabled && !readOnly
  const draftValid = isDateWithinRange(draft, type, min, max)
  const resolvedClass =
    typeof className === 'function'
      ? className({
          disabled: Boolean(disabled),
          readOnly: Boolean(readOnly),
          required: Boolean(required),
          focused: dialogOpen,
          filled: hasValidCurrent,
        })
      : className

  const commit = (next: Date) => {
    if (disabled || readOnly || !isDateWithinRange(next, type, min, max)) return
    let canceled = false
    onValueChange?.(next, {
      reason: 'input',
      event: undefined,
      cancel: () => {
        canceled = true
      },
      get canceled() {
        return canceled
      },
    })
    if (!canceled && value === undefined) setUncontrolled(next)
  }

  const openPicker = () => {
    if (disabled || readOnly) return
    const rawSeed = hasValidCurrent ? new Date(current.getTime()) : new Date()
    const seed = clampDateToRange(rawSeed, type, min, max)
    setDraft(seed)
    setViewYear(seed.getFullYear())
    setViewMonth(seed.getMonth())
    setOpen(true)
  }

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1)
    setViewYear(next.getFullYear())
    setViewMonth(next.getMonth())
  }

  const adjustTime = (field: 'hour' | 'minute', delta: number) => {
    setDraft((prev) => stepTimeField(prev, field, delta))
  }

  const firstWeekday = new Date(viewYear, viewMonth, 1).getDay()
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate()
  const showCalendar = type !== 'time'
  const showTime = type === 'time' || type === 'datetime-local'

  return (
    <>
      <OneButton
        id={id}
        disabled={disabled}
        data-testid={testId}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        aria-readonly={ariaReadOnly ?? (readOnly || undefined)}
        aria-required={ariaRequired ?? (required || undefined)}
        onClick={openPicker}
        className={cn(
          'flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-input bg-card px-3 py-2 text-left text-sm text-foreground tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 aria-[invalid=true]:border-destructive motion-reduce:transition-none',
          !hasValidCurrent && 'text-muted-foreground',
          resolvedClass,
        )}
      >
        <span className="truncate">{formatDisplay(current, type)}</span>
        <svg
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
          className="shrink-0 text-muted-foreground"
        >
          {type === 'time' ? (
            <>
              <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.4" />
              <path
                d="M8 4.75V8l2.25 1.5"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </>
          ) : (
            <>
              <rect
                x="2.25"
                y="3.25"
                width="11.5"
                height="10.5"
                rx="1.75"
                stroke="currentColor"
                strokeWidth="1.4"
              />
              <path
                d="M5.25 1.75v2.5M10.75 1.75v2.5M2.25 6.5h11.5"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </>
          )}
        </svg>
      </OneButton>

      <Dialog
        open={dialogOpen}
        onOpenChange={(nextOpen) => setOpen(nextOpen && !disabled && !readOnly)}
        presentation="sheet"
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader className="pr-0">
            <DialogTitle>
              {type === 'time'
                ? 'Select time'
                : type === 'datetime-local'
                  ? 'Select date & time'
                  : 'Select date'}
            </DialogTitle>
          </DialogHeader>

          {showCalendar ? (
            <div className="flex flex-col gap-3">
              <div dir="ltr" className="flex items-center justify-between">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Previous month"
                  onClick={() => shiftMonth(-1)}
                >
                  ‹
                </Button>
                <span className="text-sm font-medium text-foreground">
                  {formatMonthYear(viewYear, viewMonth)}
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Next month"
                  onClick={() => shiftMonth(1)}
                >
                  ›
                </Button>
              </div>
              <div className="grid grid-cols-7 gap-1 text-center">
                {WEEKDAYS.map((wd, idx) => (
                  <span
                    key={`${wd}-${idx}`}
                    className="py-1 text-xs font-medium text-muted-foreground"
                  >
                    {wd}
                  </span>
                ))}
                {Array.from({ length: firstWeekday }, (_, idx) => (
                  <span key={`pad-${idx}`} aria-hidden="true" />
                ))}
                {Array.from({ length: daysInMonth }, (_, idx) => {
                  const day = idx + 1
                  const selected =
                    draft.getFullYear() === viewYear &&
                    draft.getMonth() === viewMonth &&
                    draft.getDate() === day
                  const dayDisabled = isDayDisabled(viewYear, viewMonth, day, min, max)
                  return (
                    <OneButton
                      key={day}
                      disabled={dayDisabled}
                      aria-label={formatFullDateLabel(viewYear, viewMonth, day)}
                      aria-pressed={selected}
                      onClick={() =>
                        setDraft((prev) => {
                          const next = new Date(
                            viewYear,
                            viewMonth,
                            day,
                            prev.getHours(),
                            prev.getMinutes(),
                            prev.getSeconds(),
                            prev.getMilliseconds(),
                          )
                          return clampDateToRange(next, type, min, max)
                        })
                      }
                      className={cn(
                        'mx-auto flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border-0 text-sm tabular-nums transition-colors disabled:pointer-events-none disabled:opacity-35 motion-reduce:transition-none',
                        selected
                          ? 'bg-primary font-semibold text-primary-foreground'
                          : 'bg-transparent text-foreground hover:bg-accent',
                      )}
                    >
                      {day}
                    </OneButton>
                  )
                })}
              </div>
            </div>
          ) : null}

          {showTime ? (
            <div dir="ltr" className="flex items-center justify-center gap-4 py-2">
              <div className="flex flex-col items-center gap-1">
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Increase hour"
                  onClick={() => adjustTime('hour', 1)}
                >
                  +
                </Button>
                <span className="text-lg font-semibold text-foreground tabular-nums">
                  {String(draft.getHours()).padStart(2, '0')}
                </span>
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Decrease hour"
                  onClick={() => adjustTime('hour', -1)}
                >
                  −
                </Button>
              </div>
              <span className="text-lg font-semibold text-muted-foreground">:</span>
              <div className="flex flex-col items-center gap-1">
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Increase minute"
                  onClick={() => adjustTime('minute', 1)}
                >
                  +
                </Button>
                <span className="text-lg font-semibold text-foreground tabular-nums">
                  {String(draft.getMinutes()).padStart(2, '0')}
                </span>
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Decrease minute"
                  onClick={() => adjustTime('minute', -1)}
                >
                  −
                </Button>
              </div>
            </div>
          ) : null}

          {!draftValid ? (
            <p role="status" className="m-0 text-center text-xs text-destructive">
              Selected value is outside the allowed range.
            </p>
          ) : null}

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!draftValid || Boolean(disabled) || Boolean(readOnly)}
              onClick={() => {
                if (!draftValid || disabled || readOnly) return
                setOpen(false)
                commit(draft)
              }}
            >
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
