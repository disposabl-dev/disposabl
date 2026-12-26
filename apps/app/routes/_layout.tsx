import '../styles/globals.css'
import { NativeLayout } from '@disposabl/legacy-ui/client/auth/native'
import { api } from '../../../packages/backend/convex/_generated/api'

export default function Layout() {
  return <NativeLayout auth={api.auth} />
}
