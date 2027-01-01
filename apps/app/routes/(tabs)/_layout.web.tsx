import { useWebAuth } from '@disposabl/kit/client/auth/web'
import { SeoHead } from '@disposabl/kit/client/seo'
import {
  buildOrganizationLd,
  buildSoftwareApplicationLd,
  buildWebSiteLd,
  toAbsoluteUrl,
} from '@disposabl/kit/client/seo/schema'
import { buttonVariants } from '@disposabl/kit/client/ui'
import { useConvexAuth } from 'convex/react'
import { Link, usePathname, useRouter } from 'one'
import { plans, topups } from '../../../../payments'
import { DesktopSidebarLayoutShell } from '../../components/shell/WorkspaceShell'
import { app, authenticationEnabled, features } from '../../lib/features'
import { STORE_DOWNLOADS } from '../../lib/storeDownloads'

const PRIVATE_TITLES: Record<string, string> = {
  '/apps': 'Apps',
  '/guides': 'Guides',
  '/settings': 'Settings',
  '/chat': 'Studio',
}

function ConnectedWebAuthMenu() {
  const { isAuthenticated } = useConvexAuth()
  return (
    <div className="flex shrink-0 items-center gap-2">
      {isAuthenticated ? (
        <Link
          href="/sign-in"
          className={buttonVariants({
            variant: 'outline',
            size: 'sm',
            className: 'min-h-11 px-3.5 md:min-h-9 md:px-3',
          })}
        >
          Account
        </Link>
      ) : (
        <>
          <Link
            href="/sign-in"
            className={buttonVariants({
              variant: 'outline',
              size: 'sm',
              className:
                'min-h-11 px-3.5 md:min-h-9 md:border-transparent md:bg-transparent md:px-3',
            })}
          >
            Sign in
          </Link>
          <Link
            href="/get-started"
            className={buttonVariants({
              variant: 'default',
              size: 'sm',
              className: 'hidden md:inline-flex',
            })}
          >
            Get started
          </Link>
        </>
      )}
    </div>
  )
}

function WebAuthActions() {
  const connection = useWebAuth()
  if (!authenticationEnabled || !connection) return null
  return <ConnectedWebAuthMenu />
}

export default function WebTabsLayout() {
  const pathname = usePathname()
  const router = useRouter()
  const isHome = pathname === '/'
  const siteUrl = features.siteUrl
  const privateLabel = PRIVATE_TITLES[pathname]
  const offers = [
    ...plans.map((p) => ({
      name: `${p.name} (monthly)`,
      price: p.dollars,
      description: p.tagline,
      url: toAbsoluteUrl('/pricing', siteUrl),
    })),
    ...topups.map((t) => ({
      name: t.name,
      price: t.dollars,
      description: t.tagline,
      url: toAbsoluteUrl('/pricing', siteUrl),
    })),
  ]

  return (
    <>
      {isHome ? (
        <SeoHead
          title={features.seo.title}
          description={features.seo.description}
          keywords={features.seo.keywords}
          path="/"
          siteUrl={siteUrl}
          siteName={app.name}
          jsonLd={[
            buildOrganizationLd({
              name: features.developerName,
              url: siteUrl,
              logo: toAbsoluteUrl('/app-icon.png', siteUrl),
              email: features.supportEmail,
            }),
            buildWebSiteLd({
              name: app.name,
              description: features.seo.description,
              url: siteUrl,
              publisherName: features.developerName,
            }),
            buildSoftwareApplicationLd({
              name: app.name,
              description: features.seo.description,
              url: siteUrl,
              image: toAbsoluteUrl('/og/home.png', siteUrl),
              applicationCategory: features.seo.applicationCategory,
              operatingSystem: 'iOS, Android, macOS, Web',
              version: features.appVersion,
              developerName: features.developerName,
              downloadUrls: STORE_DOWNLOADS.map((d) => d.href),
              offers,
            }),
          ]}
        />
      ) : (
        <SeoHead
          title={privateLabel ? `${privateLabel} · ${app.name}` : app.name}
          description={features.seo.description}
          path={pathname}
          siteUrl={siteUrl}
          siteName={app.name}
          noindex
        />
      )}
      <DesktopSidebarLayoutShell
        actions={authenticationEnabled ? <WebAuthActions /> : undefined}
        onOpenLogin={authenticationEnabled ? () => router.push('/login') : undefined}
      />
    </>
  )
}
