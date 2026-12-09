import { ConvexReactClient } from 'convex/react'
import { makeFunctionReference } from 'convex/server'

// The app talks to the Convex deployment in packages/backend through a
// `ConvexReactClient` (WebSocket transport, reactive subscriptions via
// hooks like `useQuery`). This shared client is the foundation for the
// chat backend functions; the ping below is just the first call made
// through it to prove connectivity on every platform.
//
// VITE_CONVEX_URL is injected at build time: `@convex-dev/static-hosting
// deploy` sets it for web builds (production deployment on main, the
// branch preview deployment otherwise, matching the prod/preview deploy
// keys), and CI sets it for native and OTA builds. Locally, copy
// .env.example to .env.local to point at the dev deployment. The fallback
// is the production deployment (same slug as the OTA url in
// one.config.ts) so builds without the variable still connect.
const FALLBACK_CONVEX_URL = 'https://patient-giraffe-483.convex.cloud'

// packages/backend/convex/ping.ts — unauthenticated query returning "pong".
export const pingRef = makeFunctionReference<'query', Record<string, never>, string>('ping:ping')

export function getConvexUrl(): string {
  return process.env.VITE_CONVEX_URL || FALLBACK_CONVEX_URL
}

export function getConvexHost(): string {
  try {
    return new URL(getConvexUrl()).host
  } catch {
    return getConvexUrl()
  }
}

let client: ConvexReactClient | undefined
let clientUrl: string | undefined

// Create the client lazily on the client (never during SSG/prerender):
// the constructor needs a global WebSocket and throws without one.
export function getConvexReactClient(): ConvexReactClient {
  const url = getConvexUrl()
  if (!client || clientUrl !== url) {
    client = new ConvexReactClient(url)
    clientUrl = url
  }
  return client
}

// Close the shared client (e.g. on unmount) so its WebSocket and
// reconnect timers don't outlive the screen that created it.
export function disposeConvexReactClient(instance: ConvexReactClient): void {
  if (client === instance) {
    client = undefined
    clientUrl = undefined
  }
  instance.close()
}
