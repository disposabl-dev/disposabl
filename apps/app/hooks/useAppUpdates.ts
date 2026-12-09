// App update checks, ported from the deleted sandboxer hook
// (`git show 2193c0b^:apps/app/hooks/useAppUpdates.ts`) against the
// current One.Updates API (docs/native/updates.md). Checks on mount and
// when the app returns to the foreground (5s throttle). No-ops on web
// and on builds without ONE_UPDATES_PUBLIC_KEY (isEnabled === false).

import { One } from 'one'
import { useEffect, useState } from 'react'

export function useAppUpdates() {
  const [available, setAvailable] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [stagedVersion, setStagedVersion] = useState('')

  useEffect(() => {
    if (!One.Updates.isEnabled) return

    let lastCheck = 0
    const check = async () => {
      if (Date.now() - lastCheck < 5000) return
      lastCheck = Date.now()
      try {
        const staged = One.Updates.getStaged()
        if (staged) {
          setAvailable(true)
          setStagedVersion(staged.id)
          return
        }
        const res = await One.Updates.check()
        if (res.type === 'available') {
          setAvailable(true)
          setStagedVersion(res.manifest.id)
        }
      } catch {
        // offline or server unreachable
      }
    }

    void check()
    const unsubscribe = One.AppState.subscribe((state) => {
      if (state === 'active') void check()
    })
    const stagedSub = One.Updates.addStagedListener((staged) => {
      if (staged) {
        setAvailable(true)
        setStagedVersion(staged.id)
      }
    })
    return () => {
      unsubscribe()
      stagedSub.remove()
    }
  }, [])

  async function applyUpdate() {
    if (!One.Updates.isEnabled || updating) return
    setUpdating(true)
    try {
      const staged = One.Updates.getStaged()
      if (!staged) {
        const fetched = await One.Updates.fetch()
        if (fetched.type !== 'fetched') return
      }
      await One.Updates.reload()
    } finally {
      setUpdating(false)
    }
  }

  return { available, updating, applyUpdate, stagedVersion }
}
