import type { AuthApi } from '@disposabl/kit/client/auth'
import { WebAuthProvider } from '@disposabl/kit/client/auth/web'
import { Slot } from 'one'
import { api } from '../../../packages/backend/convex/_generated/api'
import { AnalyticsProvider } from '../lib/analytics'
import { app, features } from '../lib/features'

export default function Layout() {
  return (
    <WebAuthProvider
      api={api.auth as unknown as AuthApi}
      deleteAccount={api.users.deleteAccount}
      features={features}
    >
      <AnalyticsProvider
        configQuery={api.analytics.index.config}
        accountQuery={api.users.me}
        preferenceQuery={api.analytics.index.preference}
        setPreferenceMutation={api.analytics.index.setPreference}
        appName={app.name}
        appVersion={features.appVersion}
      >
        <Slot />
      </AnalyticsProvider>
    </WebAuthProvider>
  )
}
