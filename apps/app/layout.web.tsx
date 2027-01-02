import './styles/globals.css'
import { formatAppleItunesAppContent } from '@disposabl/kit/features'
import { MetaTheme, SchemeProvider, Slot } from 'one'
import { appleAppId } from './lib/features'

const appleItunesApp = formatAppleItunesAppContent(appleAppId)

export default function RootLayout() {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content"
        />
        <meta name="referrer" content="no-referrer" />
        <link rel="icon" href="/favicon.ico" sizes="48x48" />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link
          rel="icon"
          href="/favicon-light.svg"
          type="image/svg+xml"
          media="(prefers-color-scheme: light)"
        />
        <link
          rel="icon"
          href="/favicon-dark.svg"
          type="image/svg+xml"
          media="(prefers-color-scheme: dark)"
        />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <link rel="manifest" href="/manifest.webmanifest" />
        {appleItunesApp && <meta name="apple-itunes-app" content={appleItunesApp} />}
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
