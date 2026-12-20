import './WebStatic.web.css'
import { Head, MetaTheme, SchemeProvider, Slot } from 'one'
import { type ComponentType, type ReactNode } from 'react'
import { authenticationEnabled, project } from '../features'
import { WebAuthMenu, WebAuthProvider } from './auth/Provider.web'
import type { AuthApi } from './auth/client'
import type { FeedbackApi } from './feedback/Feedback'

const SEO_TITLE = `${project.name} — Build Native iOS, iPhone Duo, Android, Mac & Web Apps`
const SEO_DESCRIPTION =
  'Turn any idea into a real native app or holiday game for iPhone, iPhone Duo, Android, macOS, and the web. Speak or type a prompt, preview live, and ship with simple credit plans.'

export function WebLayout({ auth }: { auth: AuthApi }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <link rel="icon" href="/app-icon.png" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="no-referrer" />
        <meta name="description" content={SEO_DESCRIPTION} />
        <meta
          name="keywords"
          content="AI app builder, native mobile app maker, iPhone Duo app builder, holiday app maker, Christmas games creator, build iOS Android apps with AI, Disposabl"
        />
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content={project.name} />
        <meta property="og:title" content={SEO_TITLE} />
        <meta property="og:description" content={SEO_DESCRIPTION} />
        <meta property="og:image" content="/app-icon.png" />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={SEO_TITLE} />
        <meta name="twitter:description" content={SEO_DESCRIPTION} />
        <MetaTheme lightColor="#f8f5ef" darkColor="#000000" />
      </head>
      <body>
        <SchemeProvider>
          <WebAuthProvider api={auth}>
            <Slot />
          </WebAuthProvider>
        </SchemeProvider>
      </body>
    </html>
  )
}

export function WebHomePage({
  home: Home,
}: {
  home: ComponentType<{ actions?: ReactNode }>
  feedback?: FeedbackApi
}) {
  return (
    <>
      <Head>
        <title>{SEO_TITLE}</title>
      </Head>
      <Home
        actions={
          authenticationEnabled ? (
            <div className="auth-menu">
              <WebAuthMenu />
            </div>
          ) : undefined
        }
      />
    </>
  )
}
