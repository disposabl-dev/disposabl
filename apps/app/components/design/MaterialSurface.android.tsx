import { useSystemScheme } from 'one'
import { Android } from 'one/android'
import type { ComponentProps, ReactNode } from 'react'
import { useAppScheme } from '../../lib/useScheme'

/**
 * Pure Material 3 Expressive tonal surface for Android (ZERO Liquid Glass, ZERO drop shadows).
 * Uses live wallpaper-derived `Android.Color.dynamic.*` when app polarity matches OS polarity,
 * and falls back to verified scheme-matched M3 tonal tokens when the user overrides Appearance in-app.
 */
export function MaterialSurface({
  children,
  className,
  style,
  level = 'container',
}: {
  children: ReactNode
  className?: string
  style?: ComponentProps<'div'>['style']
  level?: 'low' | 'container' | 'high'
}) {
  const { value: scheme } = useAppScheme()
  const systemScheme = useSystemScheme()
  const matchesSystem = scheme === systemScheme
  const fallback =
    level === 'high'
      ? scheme === 'dark'
        ? '#25262b'
        : '#e7e4ec'
      : level === 'low'
        ? scheme === 'dark'
          ? '#141518'
          : '#f2f0eb'
        : scheme === 'dark'
          ? '#1c1d21'
          : '#efedf1'
  const dynamicBg = matchesSystem
    ? level === 'high'
      ? Android.Color.dynamic.surfaceContainerHigh
      : level === 'low'
        ? Android.Color.dynamic.surfaceContainerLow
        : Android.Color.dynamic.surfaceContainer
    : undefined

  return (
    <div
      className={className}
      style={{
        backgroundColor: dynamicBg ?? fallback,
        boxShadow: 'none',
        ...style,
      }}
    >
      {children}
    </div>
  )
}
