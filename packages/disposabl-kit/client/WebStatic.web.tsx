import { Head, MetaTheme, SchemeProvider, Slot, usePathname } from 'one'
import { project } from '../features'

const TITLES: Record<string, string> = {
  '/changelog': 'What’s new',
  '/changelog-full': 'Full changelog',
  '/legal/privacy': 'Privacy Policy',
  '/legal/terms-of-use': 'Terms of Use',
}

export function StaticWebLayout() {
  const pathname = usePathname()
  const isChangelog = pathname === '/changelog' || pathname.startsWith('/changelog/')
  const isFull = pathname === '/changelog-full' || pathname.startsWith('/changelog-full/')
  const title = TITLES[pathname] ?? (isChangelog ? 'What’s new' : isFull ? 'Full changelog' : undefined)
  const description = isChangelog
    ? `Latest updates and improvements to ${project.name}.`
    : isFull
      ? `Full deterministic repository changelog for ${project.name}.`
      : undefined

  return (
    <>
      <Head>
        <title>{title ? `${title} · ${project.name}` : project.name}</title>
        {description ? <meta name="description" content={description} /> : null}
        {isChangelog || isFull ? (
          <>
            <link rel="alternate" type="text/markdown" href={isFull ? '/changelog-full.md' : '/changelog.md'} />
            <link rel="alternate" type="application/json" href={isFull ? '/changelog-full.json' : '/changelog.json'} />
            {isChangelog ? <link rel="alternate" type="text/markdown" href="/changelog-full.md" /> : null}
          </>
        ) : null}
        <link rel="icon" href="/app-icon.png" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="no-referrer" />
        <MetaTheme lightColor="#f8f7f5" darkColor="#000000" />
      </Head>
      <SchemeProvider>
        <Slot />
      </SchemeProvider>
    </>
  )
}
