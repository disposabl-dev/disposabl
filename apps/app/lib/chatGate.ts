import { plans, topups, type Product } from '../../../payments'

export type ChatGateKind = 'billing' | 'connections' | 'posthog' | null
export type ReconnectProvider = 'github' | 'convex' | 'posthog'
export const POSTHOG_GATE_MARKER = '[[disposabl:connections:posthog]]'
export const POSTHOG_RECONNECT_MARKER = '[[disposabl:connections:posthog:reconnect]]'

const RECONNECT_GATE_RE = /\breconnect\s+(github|convex)\s+to\s+continue\b/i
const CONNECT_GATE_RE = /\bconnect\s+(?:github|convex)\s+to\s+continue\b/i
const POSTHOG_RECONNECT_RE = /\breconnect\s+posthog\s+to\s+continue\b/i
const POSTHOG_CONNECT_RE = /\bconnect\s+posthog\s+to\s+continue\b/i

export function stripPostHogGateMarker(text: string): string {
  return text
    .replaceAll(POSTHOG_RECONNECT_MARKER, '')
    .replaceAll(POSTHOG_GATE_MARKER, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function parseChatGate(text: string): {
  kind: ChatGateKind
  checkoutUrls: Partial<Record<string, string>>
  reconnectProvider?: ReconnectProvider
} {
  if (text.includes('[[disposabl:billing]]') || /out of credits/i.test(text)) {
    const checkoutUrls: Partial<Record<string, string>> = {}
    for (const m of text.matchAll(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)\s*<!--\s*product:([^\s]+)\s*-->/g,
    )) {
      if (m[2] && m[3]) checkoutUrls[m[3]] = m[2]
    }
    if (!Object.keys(checkoutUrls).length) {
      const all: readonly Product[] = [...plans, ...topups]
      for (const m of text.matchAll(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g)) {
        const found =
          m[2] && all.find((p) => (m[1] ?? '').toLowerCase().includes(p.name.toLowerCase()))
        if (found) checkoutUrls[found.id] = m[2]
      }
    }
    return { kind: 'billing', checkoutUrls }
  }
  const reconnectMatch = RECONNECT_GATE_RE.exec(text)
  if (reconnectMatch?.[1]) {
    const provider = reconnectMatch[1].toLowerCase() as ReconnectProvider
    return {
      kind: 'connections',
      checkoutUrls: {},
      reconnectProvider: provider,
    }
  }
  if (text.includes('[[disposabl:connections]]') || CONNECT_GATE_RE.test(text)) {
    return {
      kind: 'connections',
      checkoutUrls: {},
    }
  }
  if (text.includes(POSTHOG_RECONNECT_MARKER) || POSTHOG_RECONNECT_RE.test(text)) {
    return {
      kind: 'posthog',
      checkoutUrls: {},
      reconnectProvider: 'posthog',
    }
  }
  if (text.includes(POSTHOG_GATE_MARKER) || POSTHOG_CONNECT_RE.test(text)) {
    return {
      kind: 'posthog',
      checkoutUrls: {},
    }
  }
  return {
    kind: null,
    checkoutUrls: {},
  }
}
