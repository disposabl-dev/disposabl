import { ConvexReactClient } from 'convex/react'
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'
import type { ApiFromModules } from 'convex/server'
import type { setupAuth } from '../../server/auth/setup'
import type { desktopAuth } from '../../server/auth/desktop'

// One close control per dialog. A nested step may need to cancel work first.
type Cancel = (close: () => void) => void
export const CancelAction = createContext<RefObject<Cancel | undefined> | null>(null)

export function useDialogClose(close: () => void) {
  const action = useRef<Cancel | undefined>(undefined)
  return { action, dismiss: () => (action.current ? action.current(close) : close()) }
}

export function useCancel(cancel?: Cancel) {
  const action = useContext(CancelAction)
  useLayoutEffect(() => {
    if (!action || !cancel) return
    action.current = cancel
    return () => {
      action.current = undefined
    }
  }, [action, cancel])
}

// Convex connects when the first subscription mounts. Keep the client for the
// layout's lifetime, including React's development-only effect replay.
export function useAppClient() {
  const url = process.env.VITE_CONVEX_URL
  const [client] = useState(() =>
    url ? new ConvexReactClient(url, { initialAuthTokenReuse: true }) : null,
  )
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      queueMicrotask(() => {
        if (!mounted.current) void client?.close()
      })
    }
  }, [client])
  return client
}

export type AuthApi = ApiFromModules<{
  auth: ReturnType<typeof setupAuth> & ReturnType<typeof desktopAuth>
}>['auth']
export type Mode = 'sign-in' | 'sign-up'
export type Provider = 'google' | 'apple'
export type Social = {
  google: boolean
  apple: boolean
  signIn: (provider: Provider) => Promise<void>
  error?: string
}
