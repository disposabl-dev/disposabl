import * as UI from 'one/ui'
import type { ReactNode } from 'react'

export function DuoRootProvider({ children }: { children: ReactNode }) {
  return (
    <UI.ReservedRegions.Provider
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        minHeight: '100dvh',
      }}
    >
      {children}
    </UI.ReservedRegions.Provider>
  )
}
