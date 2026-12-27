import { useAppScheme as useKitAppScheme } from '@disposabl/kit/client/auth/hooks'

export function useAppScheme(): {
  value: 'light' | 'dark'
  set: (next: 'light' | 'dark' | 'system') => void
  canToggle: boolean
} {
  const { value, set } = useKitAppScheme()
  return { value, set, canToggle: true }
}
