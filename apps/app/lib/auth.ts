import type { FunctionReference } from 'convex/server'
import type { ConvexAuthApi } from '@convex-dev/auth/react'
import type {
  useSignInWithUsernamePassword,
  useSignUpWithUsernamePassword,
} from '@convex-dev/auth/methods/username-password/react'

export type { TokenStorage } from '@convex-dev/auth/react'

/** The only value that enables authentication: exactly "true". */
export function isAuthenticationEnabledValue(value: string | undefined): boolean {
  return value === 'true'
}

// Optional authentication switch (see docs/authentication.md). The canonical
// variable is DISPOSABL_AUTHENTICATION on the Convex deployment
// (packages/backend/convex/authSettings.ts); app bundles only receive
// VITE_-prefixed variables (One's environment rules), so CI mirrors the same
// setting into VITE_DISPOSABL_AUTHENTICATION at build time. Unset, empty, or
// anything but "true" keeps the app in today's no-auth mode: no auth
// provider, no sign-in screen.
export const authenticationEnabled =
  isAuthenticationEnabledValue(process.env.VITE_DISPOSABL_AUTHENTICATION) ||
  isAuthenticationEnabledValue(process.env.DISPOSABL_AUTHENTICATION)

// Function references are built by hand (see the note in components/Home.tsx):
// at runtime one is `{ [Symbol.for('functionName')]: name }`, and importing
// the backend's generated API breaks native bundling.
function mutationRef<Args extends Record<string, unknown>, Return>(name: string) {
  return {
    [Symbol.for('functionName')]: name,
  } as unknown as FunctionReference<'mutation', 'public', Args, Return>
}

function queryRef<Args extends Record<string, unknown>, Return>(name: string) {
  return {
    [Symbol.for('functionName')]: name,
  } as unknown as FunctionReference<'query', 'public', Args, Return>
}

// auth.refreshSession's result (packages/backend/convex/auth.ts).
type RefreshSessionResult =
  | {
      kind: 'rotated'
      tokens: {
        accessToken: string
        refreshToken: string
        refreshTokenExpiresAt: number
        userId: string
      }
    }
  | { kind: 'noSession' }

export const convexAuthApi: ConvexAuthApi = {
  refreshSession: mutationRef<{ refreshToken: string }, RefreshSessionResult>('auth:refreshSession'),
  signOut: mutationRef<{ refreshToken: string }, null>('auth:signOut'),
  isAuthenticated: queryRef<Record<string, never>, boolean>('auth:isAuthenticated'),
}

export type SignInWithUsernamePasswordRef = Parameters<
  typeof useSignInWithUsernamePassword
>[0]['signInWithUsernamePassword']
export type SignUpWithUsernamePasswordRef = Parameters<
  typeof useSignUpWithUsernamePassword
>[0]['signUpWithUsernamePassword']

export const signInWithUsernamePasswordRef = mutationRef(
  'auth:signInWithUsernamePassword',
) as unknown as SignInWithUsernamePasswordRef

export const signUpWithUsernamePasswordRef = mutationRef(
  'auth:signUpWithUsernamePassword',
) as unknown as SignUpWithUsernamePasswordRef

/** users.viewer (packages/backend/convex/users.ts): the signed-in username. */
export const viewerRef = queryRef<Record<string, never>, { name: string } | null>('users:viewer')
