import '../components/design/tokens.css'
import { WebAccountPage } from '@disposabl/kit/client/web-account'
import { api } from '../../../packages/backend/convex/_generated/api'

export default function AccountRoute() {
  return <WebAccountPage mcp={api.platformKeys} getFile={api.files.getFile} />
}
