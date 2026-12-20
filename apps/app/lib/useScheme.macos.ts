import { useSystemScheme } from 'one'
import { useWindow } from 'one/desktop'
import { useCallback, useEffect, useState } from 'react'
import { readStorage, writeStorage } from './native'

const SCHEME_KEY = 'disposabl.macos.scheme'
type SchemePref = 'light' | 'dark' | 'system'

function readSavedScheme(): SchemePref {
  const raw = readStorage(SCHEME_KEY)
  if (raw === 'light' || raw === 'dark' || raw === 'system') return raw
  return 'system'
}

export function useAppScheme(): {
  value: 'light' | 'dark'
  set: (next: SchemePref) => void
  canToggle: boolean
} {
  const system = useSystemScheme()
  const win = useWindow()
  const [pref, setPref] = useState<SchemePref>(readSavedScheme)

  useEffect(() => {
    try {
      win.setAppearance(pref)
    } catch {
      /* ignore outside desktop window context */
    }
  }, [pref, win])

  const set = useCallback(
    (next: SchemePref) => {
      setPref(next)
      writeStorage(SCHEME_KEY, next)
      try {
        win.setAppearance(next)
      } catch {
        /* ignore */
      }
    },
    [win],
  )

  const resolved: 'light' | 'dark' =
    pref === 'system' ? (system === 'dark' ? 'dark' : 'light') : pref

  return {
    value: resolved,
    set,
    canToggle: true,
  }
}
