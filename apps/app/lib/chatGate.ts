import { plans, topups, type Product } from '../../../payments'

export type ChatGateKind = 'billing' | 'connections' | null

const CONNECTIONS_GATE_RE = /\b(?:re)?connect\s+(?:github|convex)\s+to\s+continue\b/i

export function parseChatGate(text: string): {
  kind: ChatGateKind
  checkoutUrls: Partial<Record<string, string>>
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
  return {
    kind:
      text.includes('[[disposabl:connections]]') || CONNECTIONS_GATE_RE.test(text)
        ? 'connections'
        : null,
    checkoutUrls: {},
  }
}
