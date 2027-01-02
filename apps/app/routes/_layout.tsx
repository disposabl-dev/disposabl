import type { AuthApi } from '@disposabl/kit/client/auth'
import { NativeAuthProvider, NativeRootLayout } from '@disposabl/kit/client/auth/native'
import { api } from '../../../packages/backend/convex/_generated/api'
import { AnalyticsProvider } from '../lib/analytics'
import { app, features } from '../lib/features'

export default function Layout() {
  return (
    <NativeAuthProvider
      auth={api.auth as unknown as AuthApi}
      deleteAccount={api.users.deleteAccount}
      features={features}
      installMacMenu={Boolean(app.platforms?.includes('macos'))}
    >
      <AnalyticsProvider
        configQuery={api.analytics.index.config}
        accountQuery={api.users.me}
        preferenceQuery={api.analytics.index.preference}
        setPreferenceMutation={api.analytics.index.setPreference}
        appName={app.name}
        appVersion={features.appVersion}
      >
        <NativeRootLayout installMacMenu={Boolean(app.platforms?.includes('macos'))} />
      </AnalyticsProvider>
    </NativeAuthProvider>
  )
}
