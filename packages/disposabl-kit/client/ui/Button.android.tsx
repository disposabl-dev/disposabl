import './ui.css'
import { Android } from 'one/android'
import { Button as UiButton, Spinner } from 'one/ui'
import { hapticSelection } from './haptic'
import type { ButtonProps } from './types'

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(' ')

function resolvePlainLabel(label: string | undefined, children: ButtonProps['children']): string | null {
  if (typeof label === 'string') return label
  if (typeof children === 'string' || typeof children === 'number') return String(children)
  return null
}

export function Button({
  children,
  label,
  variant = 'primary',
  size = 'md',
  androidIcon,
  disabled,
  loading,
  haptic = true,
  className,
  style,
  'aria-label': ariaLabel,
  onClick,
}: ButtonProps) {
  const plainLabel = !loading ? resolvePlainLabel(label, children) : null
  const press = () => {
    if (disabled || loading) return
    if (haptic) hapticSelection()
    onClick?.()
  }

  if (plainLabel !== null && plainLabel.length === 0 && androidIcon) {
    return (
      <Android.IconButton
        disabled={Boolean(disabled)}
        accessibilityLabel={ariaLabel ?? androidIcon}
        onPress={press}
        style={style as never}
      >
        <Android.Icon name={androidIcon as never} />
      </Android.IconButton>
    )
  }

  if (plainLabel !== null && plainLabel.length > 0) {
    const composeVariant =
      variant === 'primary' || variant === 'destructive'
        ? 'filled'
        : variant === 'secondary'
          ? 'tonal'
          : 'text'
    return (
      <Android.Button
        label={plainLabel}
        variant={composeVariant}
        tone={variant === 'destructive' ? 'danger' : 'default'}
        icon={androidIcon as never}
        disabled={Boolean(disabled)}
        accessibilityLabel={ariaLabel ?? plainLabel}
        onPress={press}
        style={style as never}
      />
    )
  }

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
      onClick={press}
    >
      {loading ? <Spinner /> : null}
      {children ?? label}
    </UiButton>
  )
}
