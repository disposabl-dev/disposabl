import { useSystemScheme } from 'one'
import { Android } from 'one/android'
import type { ReactNode } from 'react'
import { useAppScheme } from '../../lib/useScheme'
import type { HostProps } from '@disposabl/kit/client/ui/utils'

const FALLBACK = {
  light: { low: '#f2f0eb', container: '#efedf1', high: '#e7e4ec' },
  dark: { low: '#141518', container: '#1c1d21', high: '#25262b' },
} as const
type Level = 'low' | 'container' | 'high'
type Props = {
  children: ReactNode
  className?: string
  style?: HostProps<'div'>['style']
  level?: Level
}

const readBg = (level: Level) => {
  try {
    const d = Android.Color.dynamic
    return level === 'high'
      ? d.surfaceContainerHigh
      : level === 'low'
        ? d.surfaceContainerLow
        : d.surfaceContainer
  } catch {
    return undefined
  }
}

export function MaterialSurface({ children, className, style, level = 'container' }: Props) {
  const { value: scheme } = useAppScheme()
  const bg = scheme === useSystemScheme() ? readBg(level) : undefined
  return (
    <div
      className={className}
      style={{ backgroundColor: bg ?? FALLBACK[scheme][level], boxShadow: 'none', ...style }}
    >
      {children}
    </div>
  )
}
