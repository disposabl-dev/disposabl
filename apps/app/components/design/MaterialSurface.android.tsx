import { Android } from 'one/android'
import type { ComponentProps, ReactNode } from 'react'
import { useAppScheme } from '../../lib/useScheme'

/**
 * Pure Material 3 Expressive tonal surface for Android (ZERO Liquid Glass, ZERO drop shadows).
 * Re-reads dynamic wallpaper color roles whenever the app color scheme changes.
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
  // Subscribe to scheme changes so dynamic Material You color snapshots stay fresh.
  const { value: scheme } = useAppScheme()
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
  const dynamicBg =
    level === 'high'
      ? Android.Color.dynamic.surfaceContainerHigh
      : level === 'low'
        ? Android.Color.dynamic.surfaceContainerLow
        : Android.Color.dynamic.surfaceContainer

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
