import { NativeLayout } from '@disposabl/kit/client/auth/native'
import { api } from '../../../packages/backend/convex/_generated/api'

if (process.env.ONE_PLATFORM === 'macos') {
  void import('@disposabl/kit/macos').then(({ AppMenu }) => AppMenu.install())
}

export default function Layout() {
  return <NativeLayout api={api.auth} />
}
