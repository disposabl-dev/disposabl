import { HomeScreen } from '../../components/home/HomeScreen'
import { TabPage } from '../../components/shell/WorkspaceShell'

export default function HomeTab() {
  return (
    <TabPage tab="home">
      <HomeScreen />
    </TabPage>
  )
}
