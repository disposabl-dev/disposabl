import type { ReactNode } from 'react'
import { cn, type HostProps } from '../../lib/utils'

export type BannerTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

const TONE_CLASSES: Record<BannerTone, string> = {
  neutral: 'border-border bg-muted text-foreground',
  info: 'border-[light-dark(rgba(29,95,184,0.24),rgba(107,179,255,0.28))] bg-[light-dark(#eef5ff,#111f33)] text-foreground',
  success:
    'border-[light-dark(rgba(20,108,67,0.24),rgba(52,211,153,0.28))] bg-[light-dark(#e7f5ed,#10261b)] text-foreground',
  warning:
    'border-[light-dark(rgba(154,77,4,0.24),rgba(251,191,36,0.28))] bg-[light-dark(#fef5e1,#2e1f07)] text-foreground',
  danger:
    'border-[light-dark(rgba(185,28,46,0.26),rgba(255,107,122,0.3))] bg-[light-dark(#fef1f2,#2b1215)] text-foreground',
}

export interface BannerProps {
  title: string
  description?: string
  tone?: BannerTone
  icon?: ReactNode
  action?: ReactNode
  className?: string
  style?: HostProps<'div'>['style']
}

export function Banner({
  title,
  description,
  tone = 'neutral',
  icon,
  action,
  className,
  style,
}: BannerProps) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(
        'flex flex-row items-start gap-3 rounded-lg border px-3.5 py-3',
        TONE_CLASSES[tone],
        className,
      )}
      style={style}
    >
      {icon}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-semibold text-foreground">{title}</span>
        {description ? (
          <span className="text-xs leading-relaxed text-muted-foreground">{description}</span>
        ) : null}
      </div>
      {action}
    </div>
  )
}
