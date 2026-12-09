import { One } from 'one'
import { useEffect, useState } from 'react'

// Checks for a signed JS OTA update on launch and when the app returns to
// the foreground. No-ops on web/macOS and on builds compiled without
// ONE_UPDATES_PUBLIC_KEY (One.Updates.isEnabled === false).
export function useAppUpdates() {
  const [available, setAvailable] = useState(false)
  const [updating, setUpdating] = useState(false)

  useEffect(() => {
    if (!One.Updates.isEnabled) return

    let lastCheck = 0
    const check = async () => {
      if (Date.now() - lastCheck < 5000) return
      lastCheck = Date.now()
      try {
        if (One.Updates.getStaged()) {
          setAvailable(true)
          return
        }
        const res = await One.Updates.check()
        if (res.type === 'available') setAvailable(true)
      } catch {
        // offline or server unreachable
      }
    }

    void check()
    return One.AppState.subscribe((state) => {
      if (state === 'active') void check()
    })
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

  return { available, updating, applyUpdate }
}
