import './ui.css'
import { iOS } from 'one/ios'
import { Button as UiButton, Spinner } from 'one/ui'
import { hapticSelection } from './haptic'
import type { ButtonProps } from './types'

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(' ')

function resolvePlainLabel(label: string | undefined, children: ButtonProps['children']): string | null {
  if (typeof label === 'string') return label
  if (typeof children === 'string' || typeof children === 'number') return String(children)
  if (children === undefined || children === null) return ''
  return null
}

export function Button({
  children,
  label,
  variant = 'primary',
  size = 'md',
  systemImage,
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

  if (plainLabel !== null && (plainLabel.length > 0 || systemImage)) {
    const buttonStyle =
      variant === 'primary'
        ? 'glassProminent'
        : variant === 'ghost'
          ? 'plain'
          : 'glass'
    const controlSize = size === 'sm' ? 'small' : size === 'lg' ? 'large' : 'regular'
    const isCircle = plainLabel.length === 0 && Boolean(systemImage)
    return (
      <iOS.Button
        label={plainLabel}
        systemImage={(systemImage ?? '') as never}
        buttonRole={variant === 'destructive' ? 'destructive' : ''}
        accessibilityLabel={ariaLabel ?? (plainLabel || systemImage)}
        onPress={press}
        swiftStyle={{
          buttonStyle,
          controlSize,
          buttonBorderShape: isCircle ? 'circle' : 'capsule',
          disabled: Boolean(disabled),
        }}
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
