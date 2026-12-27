import type { ReactNode } from 'react'
import { cn, type HostProps } from '@disposabl/kit/client/ui/utils'

const LEVEL = {
  low: 'bg-secondary',
  container: 'bg-[light-dark(#efedf1,#1c1d21)]',
  high: 'bg-[light-dark(#e7e4ec,#25262b)]',
} as const
type Props = {
  children: ReactNode
  className?: string
  style?: HostProps<'div'>['style']
  level?: keyof typeof LEVEL
}

export const MaterialSurface = ({ children, className, style, level = 'container' }: Props) => (
  <div className={cn(LEVEL[level], 'shadow-none', className)} style={style}>
    {children}
  </div>
)
