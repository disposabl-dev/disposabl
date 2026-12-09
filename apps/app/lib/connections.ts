import type { FunctionReference } from 'convex/server'

// Connections client refs + types (S9). Pure module: no `one` runtime
// import (one/test cannot resolve it), mirrored on lib/billing.ts.
// Backend connections functions do not exist yet — these refs compile
// standalone and the onboarding UI runs over local stub state until the
// backend chat lands them (WIRING comments in components/onboarding).
//
// Exact named its per-provider operations
// `connections/<provider>/internal:connect|disconnect` and the status
// read `connections/internal:status`, reached via its platform-call
// bridge; One calls Convex functions directly, so refs keep those names.

export type ConnectionProvider = 'github' | 'convex' | 'apple' | 'play'

export interface ConnectionState {
  provider: ConnectionProvider
  connected: boolean
  accountLabel?: string
}

/** Row order in the onboarding connections stage (Exact onboarding.contract:104). */
export const CONNECTION_PROVIDERS: ConnectionProvider[] = ['github', 'convex', 'apple', 'play']

/** All-disconnected stub used until `connections/internal:status` lands. */
export function disconnectedConnections(): ConnectionState[] {
  return CONNECTION_PROVIDERS.map((provider) => ({ provider, connected: false }))
}

/**
 * Continue gate from Exact onboarding.contract:118 — GitHub and Convex
 * must both be connected. Apple/Google Play are optional.
 */
export function requiredConnected(states: readonly ConnectionState[]): boolean {
  const byProvider = new Map(states.map((s) => [s.provider, s.connected]))
  return byProvider.get('github') === true && byProvider.get('convex') === true
}

// Hand-built refs (Symbol.for('functionName')) — see lib/billing.ts.

function queryRef<Args extends Record<string, unknown>, Return>(name: string) {
  return {
    [Symbol.for('functionName')]: name,
  } as unknown as FunctionReference<'query', 'public', Args, Return>
}

function actionRef<Args extends Record<string, unknown>, Return>(name: string) {
  return {
    [Symbol.for('functionName')]: name,
  } as unknown as FunctionReference<'action', 'public', Args, Return>
}

/** connections/internal:status — every provider's state for the signed-in user. */
export const statusRef = queryRef<Record<string, never>, ConnectionState[]>(
  'connections/internal:status',
)

/** OAuth-start result where applicable: a URL to open, when the provider has one. */
export type ConnectResult = { url?: string }

export const connectGitHubRef = actionRef<Record<string, never>, ConnectResult>(
  'connections/github/internal:connect',
)
export const disconnectGitHubRef = actionRef<Record<string, never>, { ok: boolean }>(
  'connections/github/internal:disconnect',
)
export const connectConvexRef = actionRef<Record<string, never>, ConnectResult>(
  'connections/convex/internal:connect',
)
export const disconnectConvexRef = actionRef<Record<string, never>, { ok: boolean }>(
  'connections/convex/internal:disconnect',
)
export const connectAppleRef = actionRef<Record<string, never>, ConnectResult>(
  'connections/apple/internal:connect',
)
export const disconnectAppleRef = actionRef<Record<string, never>, { ok: boolean }>(
  'connections/apple/internal:disconnect',
)
export const connectPlayRef = actionRef<Record<string, never>, ConnectResult>(
  'connections/play/internal:connect',
)
export const disconnectPlayRef = actionRef<Record<string, never>, { ok: boolean }>(
  'connections/play/internal:disconnect',
)
