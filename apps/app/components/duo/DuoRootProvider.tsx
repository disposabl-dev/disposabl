import { platform } from 'one'
import { ReservedRegions } from 'one/ui'
import type { ReactNode } from 'react'

const STYLE = { flex: 1, display: 'flex', flexDirection: 'column', minHeight: '100dvh' } as const

export const DuoRootProvider = ({ children }: { children: ReactNode }) =>
  platform === 'macos' ? (
    <div style={STYLE}>{children}</div>
  ) : (
    <ReservedRegions.Provider style={STYLE}>{children}</ReservedRegions.Provider>
  )
