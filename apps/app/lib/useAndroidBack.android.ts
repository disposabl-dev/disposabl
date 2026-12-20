import { addAndroidBackHandler } from 'one/android/back'
import { useEffect } from 'react'

export function useAndroidBack(enabled: boolean, onBack: () => void): void {
  useEffect(() => {
    if (!enabled) return
    return addAndroidBackHandler(() => {
      onBack()
      return true
    })
  }, [enabled, onBack])
}
