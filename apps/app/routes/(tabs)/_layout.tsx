import { NativeHome } from '@disposabl/legacy-ui/client/auth/native'
import { api } from '../../../../packages/backend/convex/_generated/api'
import { NativeTabsLayoutShell } from '../../components/shell/WorkspaceShell'

export default function TabsLayout() {
  return <NativeHome home={NativeTabsLayoutShell} feedback={api.feedback} customChrome />
}
