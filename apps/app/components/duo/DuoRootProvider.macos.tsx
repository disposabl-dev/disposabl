import type { ReactNode } from 'react'

export function DuoRootProvider({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        minHeight: '100dvh',
      }}
    >
      {children}
    </div>
  )
}
