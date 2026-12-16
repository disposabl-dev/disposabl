import { useEffect } from 'react'

export function useDictationEscape(active: boolean, onCancel: () => void) {
  useEffect(() => {
    if (!active || typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCancel()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, onCancel])
}
