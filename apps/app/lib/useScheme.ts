import { useUserScheme } from 'one'

export function useAppScheme(): {
  value: 'light' | 'dark'
  set: (next: 'light' | 'dark' | 'system') => void
  canToggle: boolean
} {
  const { value, set } = useUserScheme()
  return { value, set, canToggle: true }
}
