import { addAndroidBackHandler } from 'one/android/back'
import { useEffect, useRef } from 'react'

export function useAndroidBack(enabled: boolean, onBack: () => void): void {
  const onBackRef = useRef(onBack)
  onBackRef.current = onBack

  useEffect(() => {
    if (!enabled) return
    return addAndroidBackHandler(() => {
      onBackRef.current()
    })
  }, [enabled])
}
