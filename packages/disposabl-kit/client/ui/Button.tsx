import './ui.css'
import { Button as UiButton, Spinner } from 'one/ui'
import { hapticSelection } from './haptic'
import type { ButtonProps } from './types'

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(' ')

export function Button({
  children,
  label,
  variant = 'primary',
  size = 'md',
  disabled,
  loading,
  haptic = true,
  className,
  style,
  'aria-label': ariaLabel,
  onClick,
}: ButtonProps) {
  const content = children ?? label
  return (
    <UiButton
      disabled={disabled || loading}
      aria-label={ariaLabel}
      className={cx(
        'dsui-btn',
        `dsui-btn-${variant}`,
        size !== 'md' && `dsui-btn-${size}`,
        className,
      )}
      style={style}
      onClick={() => {
        if (haptic) hapticSelection()
        onClick?.()
      }}
    >
      {loading ? <Spinner /> : null}
      {content}
    </UiButton>
  )
}
