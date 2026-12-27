import { EdgeFade } from 'one/ui'
import type { ReactNode } from 'react'

type Props = {
  children: ReactNode
  top?: number
  bottom?: number
  style?: { flex?: number; minHeight?: number; width?: string | number }
}
export const ScrollEdgeFade = ({ children, top = 16, bottom, style }: Props) => (
  <EdgeFade top={top} bottom={bottom} style={style}>
    {children}
  </EdgeFade>
)
