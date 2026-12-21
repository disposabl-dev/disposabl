import { Scroll } from 'one/ui'
import { SettingsView } from '../components/settings/SettingsView'

export default function SettingsWebPage() {
  return (
    <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ flexGrow: 1 }}>
      <SettingsView embeddedPage />
    </Scroll>
  )
}
