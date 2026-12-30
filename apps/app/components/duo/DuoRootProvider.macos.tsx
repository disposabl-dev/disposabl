import type { ReactNode } from 'react'

const STYLE = { flex: 1, display: 'flex', flexDirection: 'column', minHeight: '100dvh' } as const

export const DuoRootProvider = ({ children }: { children: ReactNode }) => (
  <div style={STYLE}>{children}</div>
)
