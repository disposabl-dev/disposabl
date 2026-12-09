import { ConvexHttpClient } from 'convex/browser'
import { makeFunctionReference } from 'convex/server'

// The app talks to the Convex deployment in packages/backend.
// VITE_CONVEX_URL is injected at build time: `@convex-dev/static-hosting
// deploy` sets it for web builds (production deployment on main, the
// branch preview deployment otherwise, matching the prod/preview deploy
// keys), and CI sets it for native and OTA builds. Locally, copy
// .env.example to .env.local to point at the dev deployment. The fallback
// is the production deployment (same slug as the OTA url in
// one.config.ts) so builds without the variable still connect.
const FALLBACK_CONVEX_URL = 'https://patient-giraffe-483.convex.cloud'

// packages/backend/convex/ping.ts — unauthenticated query returning "pong".
const pingRef = makeFunctionReference<'query', Record<string, never>, string>('ping:ping')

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

let client: ConvexHttpClient | undefined
let clientUrl: string | undefined

function getConvexClient(): ConvexHttpClient {
  const url = getConvexUrl()
  if (!client || clientUrl !== url) {
    client = new ConvexHttpClient(url, { logger: false })
    clientUrl = url
  }
  return client
}

export async function pingConvex(): Promise<string> {
  return getConvexClient().query(pingRef, {})
}
