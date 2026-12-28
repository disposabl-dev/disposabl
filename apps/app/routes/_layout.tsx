import type { AuthApi } from '@disposabl/kit/client/auth'
import { NativeAuthProvider } from '@disposabl/kit/client/auth/native'
import { api } from '../../../packages/backend/convex/_generated/api'
import { app, features } from '../lib/features'

export default function Layout() {
  return (
    <NativeAuthProvider
      auth={api.auth as unknown as AuthApi}
      deleteAccount={api.users.deleteAccount}
      features={features}
      installMacMenu={Boolean(app.platforms?.includes('macos'))}
    />
  )
}
