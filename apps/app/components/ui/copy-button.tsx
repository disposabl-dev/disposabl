import { One } from 'one'
import { Button as OneButton } from 'one/ui'
import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { cn, partClassName } from '../../lib/utils'
import { buttonVariants, type ButtonSize, type ButtonVariant } from './button'

export type CopyButtonProps = Omit<ComponentProps<typeof OneButton>, 'size' | 'onClick'> & {
  /** Text copied to the clipboard when pressed. */
  value: string
  /** Optional visible label when idle (omit for icon-only mode). */
  label?: string
  /** Label shown briefly after copying succeeds. */
  copiedLabel?: string
  /** How long the confirmation state remains visible, in milliseconds. */
  copiedDurationMs?: number
  variant?: ButtonVariant
  size?: ButtonSize
  onCopied?: () => void
}

export function CopyButton({
  value,
  label,
  copiedLabel = 'Copied',
  copiedDurationMs = 1800,
  variant = 'outline',
  size,
  className,
  disabled,
  onCopied,
  'aria-label': ariaLabel,
  ...props
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const iconOnly = !label
  const resolvedSize: ButtonSize = size ?? (iconOnly ? 'icon' : 'sm')

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  function handleCopy() {
    if (disabled) return
    void One.Clipboard.setString(value)
      .then((ok) => {
        if (!ok) return
        setCopied(true)
        onCopied?.()
        try {
          One.Haptics.notification('success')
        } catch {
          // Haptics are unavailable on web/desktop targets.
        }
        if (timerRef.current) clearTimeout(timerRef.current)
        timerRef.current = setTimeout(() => {
          setCopied(false)
          timerRef.current = null
        }, copiedDurationMs)
      })
      .catch(() => {})
  }

  const accessibleLabel = copied
    ? copiedLabel
    : (ariaLabel ?? (label ? undefined : 'Copy to clipboard'))

  return (
    <OneButton
      disabled={disabled}
      aria-label={accessibleLabel}
      data-copied={copied ? '' : undefined}
      onClick={handleCopy}
      className={partClassName(
        cn(
          buttonVariants({ variant, size: resolvedSize }),
          'group/copy',
          copied && 'animate-pulse-confirm',
        ),
        className,
      )}
      {...props}
    >
      <span className="inline-flex items-center justify-center gap-2 transition-transform duration-150 ease-out group-active/copy:scale-[0.96] group-disabled/copy:scale-100 group-data-[disabled]/copy:scale-100 motion-reduce:transition-none motion-reduce:group-active/copy:scale-100">
        <span
          className="relative flex h-4 w-4 shrink-0 items-center justify-center"
          aria-hidden="true"
        >
          {copied ? (
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <path
                d="M3.25 8.5 6.5 11.75 12.75 4.75"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="animate-checkmark-draw"
              />
            </svg>
          ) : (
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <rect
                x="5.5"
                y="5.5"
                width="7.5"
                height="8"
                rx="1.5"
                stroke="currentColor"
                strokeWidth="1.4"
              />
              <path
                d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
          )}
        </span>
        {label ? <span>{copied ? copiedLabel : label}</span> : null}
      </span>
    </OneButton>
  )
}
