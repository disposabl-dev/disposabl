import { SeoHead } from '@disposabl/kit/client/seo'
import { Scroll } from 'one/ui'
import { SettingsView } from '../components/settings/SettingsView'
import { features, project } from '../lib/features'

export default function SettingsWebPage() {
  return (
    <>
      <SeoHead
        title={`Settings · ${project.name}`}
        description={`Manage your ${project.name} workspace and account settings.`}
        path="/settings"
        siteUrl={features.siteUrl}
        siteName={project.name}
        noindex
      />
      <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ flexGrow: 1 }}>
        <SettingsView embeddedPage />
      </Scroll>
    </>
  )
}
