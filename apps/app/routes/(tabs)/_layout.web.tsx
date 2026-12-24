import '../../components/studio.web.css'
import { WebHomePage } from '@disposabl/legacy-ui/client/web'
import { api } from '../../../../packages/backend/convex/_generated/api'
import { DesktopSidebarLayoutShell } from '../../components/shell/WorkspaceShell'

export default function WebTabsLayout() {
  return <WebHomePage home={DesktopSidebarLayoutShell} feedback={api.feedback} />
}
