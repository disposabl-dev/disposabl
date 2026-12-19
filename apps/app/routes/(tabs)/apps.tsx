import { AppsListScreen } from '../../components/apps/AppsListScreen'
import { TabPage } from '../../components/shell/WorkspaceShell'

export default function AppsTab() {
  return (
    <TabPage tab="apps">
      <AppsListScreen />
    </TabPage>
  )
}
