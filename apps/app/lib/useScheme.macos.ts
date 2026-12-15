import { useSystemScheme } from 'one'

export function useAppScheme(): {
  value: 'light' | 'dark'
  set: (next: 'light' | 'dark' | 'system') => void
  canToggle: boolean
} {
  const value = useSystemScheme()
  return {
    value: value === 'dark' ? 'dark' : 'light',
    set: () => {},
    canToggle: false,
  }
}
