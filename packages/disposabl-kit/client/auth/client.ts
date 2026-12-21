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
import { project } from '../../features'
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
export type Mode = 'sign-in' | 'sign-up' | 'forgot-password'
export type EmailFlowKind = 'validate-email' | 'reset-password' | 'confirm-email-change'
export type Provider = 'google' | 'apple'
export type Social = {
  google: boolean
  apple: boolean
  signIn: (provider: Provider) => Promise<void>
  error?: string
}

const VALID_EMAIL_FLOWS = new Set<string>([
  'validate-email',
  'reset-password',
  'confirm-email-change',
])

export function extractEmailCode(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (trimmed.includes('://') || trimmed.includes('?')) {
    try {
      const parsed = new URL(trimmed.startsWith('?') ? `https://example.invalid/${trimmed}` : trimmed)
      const code = parsed.searchParams.get('code')?.trim()
      if (code) return code
    } catch {
      const match = trimmed.match(/[?&]code=([^&#]+)/)
      if (match?.[1]) {
        try {
          return decodeURIComponent(match[1]).trim()
        } catch {
          return match[1].trim()
        }
      }
    }
  }
  return trimmed
}

export function mobileAuthDeepLink(flow: EmailFlowKind, code: string): string {
  const scheme = project.scheme.toLowerCase()
  return `${scheme}://auth/${flow}?code=${encodeURIComponent(code.trim())}`
}

export function parseMobileAuthDeepLink(
  rawUrl: string,
): { flow: EmailFlowKind; code: string } | null {
  try {
    const parsed = new URL(rawUrl)
    const scheme = project.scheme.toLowerCase() + ':'
    if (parsed.protocol.toLowerCase() !== scheme) return null
    const path = `${parsed.hostname}${parsed.pathname}`.replace(/^\/+|\/+$/g, '')
    const parts = path.split('/').filter(Boolean)
    const flow = parts[0] === 'auth' ? parts[1] : parts[0]
    if (!flow || !VALID_EMAIL_FLOWS.has(flow)) return null
    const code = parsed.searchParams.get('code')?.trim()
    if (!code) return null
    return { flow: flow as EmailFlowKind, code }
  } catch {
    return null
  }
}
