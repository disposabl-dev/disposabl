import '../styles/globals.css'
import { WebLayout } from '@disposabl/legacy-ui/client/web'
import { api } from '../../../packages/backend/convex/_generated/api'

export default function Layout() {
  return <WebLayout auth={api.auth} />
}
