import './WebStatic.web.css'
import { MetaTheme, SchemeProvider, Slot } from 'one'

export function StaticWebLayout() {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <link rel="icon" href="/app-icon.png" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="no-referrer" />
        <MetaTheme lightColor="#f8f5ef" darkColor="#000000" />
      </head>
      <body>
        <SchemeProvider>
          <Slot />
        </SchemeProvider>
      </body>
    </html>
  )
}
