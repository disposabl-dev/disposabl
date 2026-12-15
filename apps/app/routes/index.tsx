import { NativeHome } from '@disposabl/kit/client/auth/native'
import { api } from '../../../packages/backend/convex/_generated/api'
import Home from '../components/Home'

export default function Index() {
  return <NativeHome home={Home} feedback={api.feedback} customChrome />
}
