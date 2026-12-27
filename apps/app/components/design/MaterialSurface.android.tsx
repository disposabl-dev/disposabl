import { useSystemScheme } from 'one'
import { Android } from 'one/android'
import type { ReactNode } from 'react'
import { useAppScheme } from '../../lib/useScheme'
import { cn, type HostProps } from '../../lib/utils'

const FALLBACK = {
  light: { low: 'bg-[#f2f0eb]', container: 'bg-[#efedf1]', high: 'bg-[#e7e4ec]' },
  dark: { low: 'bg-[#141518]', container: 'bg-[#1c1d21]', high: 'bg-[#25262b]' },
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
      className={cn(!bg && FALLBACK[scheme][level], 'shadow-none', className)}
      style={bg ? { backgroundColor: bg, ...style } : style}
    >
      {children}
    </div>
  )
}
