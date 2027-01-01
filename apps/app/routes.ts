import type { RouteConfig } from 'one/routes'
import {
  changelogPaths,
  emailFlowPaths,
  getAccountPaths,
  getOpenApiPaths,
  legalPaths,
} from '@disposabl/kit/routes'
import { discoverContentPaths } from '@disposabl/kit/scripts/docs-build'
import { features } from './lib/features'

const { docsPaths, blogPaths } = discoverContentPaths()
const accountPaths = getAccountPaths(features, [...emailFlowPaths, '/download'])
const openApiPaths = getOpenApiPaths(features)
const webRoutes = (paths: readonly string[], file: string) =>
  paths.map((path) => ({ kind: 'route' as const, path: path.slice(1), file }))

export default [
  {
    kind: 'layout',
    file: './layout.tsx',
    children: [
      { kind: 'dir', prefix: '', directory: './routes' },
      {
        kind: 'layout',
        file: './routes/_layout.web.tsx',
        children: [
          {
            kind: 'layout',
            file: './routes/(tabs)/_layout.web.tsx',
            children: [
              { kind: 'route' as const, path: 'settings', file: './web/settings.web.tsx' },
              {
                kind: 'route' as const,
                path: 'apps/:appId',
                file: './routes/(tabs)/apps.tsx',
                options: { mode: 'spa' as const },
              },
              {
                kind: 'route' as const,
                path: 'apps/:appId/settings',
                file: './routes/(tabs)/apps.tsx',
                options: { mode: 'spa' as const },
              },
              {
                kind: 'route' as const,
                path: 'apps/:appId/stores/app-store',
                file: './routes/(tabs)/apps.tsx',
                options: { mode: 'spa' as const },
              },
              {
                kind: 'route' as const,
                path: 'apps/:appId/stores/play-store',
                file: './routes/(tabs)/apps.tsx',
                options: { mode: 'spa' as const },
              },
            ],
          },
          { kind: 'route' as const, path: 'showcase', file: './web/showcase.web.tsx' },
          ...webRoutes(accountPaths, './web/account.web.tsx'),
        ],
      },
      ...webRoutes(changelogPaths, './web/changelog.web.tsx'),
      ...webRoutes(legalPaths, './web/legal.web.tsx'),
      ...webRoutes(openApiPaths, './web/openapi.web.tsx'),
      ...webRoutes(docsPaths, './web/docs.web.tsx'),
      ...webRoutes(blogPaths, './web/blog.web.tsx'),
      { kind: 'route' as const, path: 'pricing', file: './web/pricing.web.tsx' },
      { kind: 'route' as const, path: 'downloads', file: './web/downloads.web.tsx' },
      { kind: 'route' as const, path: 'start', file: './web/start.web.tsx' },
    ],
  },
] satisfies RouteConfig
