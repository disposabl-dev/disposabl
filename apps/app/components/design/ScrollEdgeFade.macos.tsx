import type { ReactNode } from 'react'

type Props = {
  children: ReactNode
  top?: number
  bottom?: number
  style?: { flex?: number; minHeight?: number; width?: string | number }
}
export const ScrollEdgeFade = ({ children, style }: Props) => (
  <div className="flex min-h-0 flex-col" style={style}>
    {children}
  </div>
)
