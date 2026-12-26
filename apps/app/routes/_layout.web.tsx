import type { AuthApi } from '@disposabl/kit/client/auth'
import { WebAuthProvider } from '@disposabl/kit/client/auth/web'
import { Slot } from 'one'
import { api } from '../../../packages/backend/convex/_generated/api'
import { features } from '../lib/features'

export default function Layout() {
  return (
    <WebAuthProvider
      api={api.auth as unknown as AuthApi}
      deleteAccount={api.v2.users.deleteAccount}
      features={features}
    >
      <Slot />
    </WebAuthProvider>
  )
}
