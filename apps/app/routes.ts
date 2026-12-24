import type { RouteConfig } from 'one/routes'
import {
  changelogPaths,
  emailFlowPaths,
  getAccountPaths,
  getOpenApiPaths,
  legalPaths,
} from '@disposabl/kit/routes'
import { discoverContentPaths } from '@disposabl/kit/scripts/docs-build'
import { features } from '@disposabl/legacy-ui/features'

const { docsPaths, blogPaths } = discoverContentPaths()
const accountPaths = getAccountPaths(features, [...emailFlowPaths, '/download'])
const openApiPaths = getOpenApiPaths(features)

export default [
  { kind: 'dir', prefix: '', directory: './routes' },
  {
    kind: 'layout',
    file: './routes/_layout.web.tsx',
    children: [
      {
        kind: 'layout',
        file: './routes/(tabs)/_layout.web.tsx',
        children: [{ kind: 'route' as const, path: 'settings', file: './web/settings.web.tsx' }],
      },
      ...accountPaths.map((path) => ({
        kind: 'route' as const,
        path: path.slice(1),
        file: './web/account.web.tsx',
      })),
    ],
  },
  {
    kind: 'layout',
    file: './web/_static.web.tsx',
    children: [
      ...changelogPaths.map((path) => ({
        kind: 'route' as const,
        path: path.slice(1),
        file: './web/changelog.web.tsx',
      })),
      ...legalPaths.map((path) => ({
        kind: 'route' as const,
        path: path.slice(1),
        file: './web/legal.web.tsx',
      })),
      ...openApiPaths.map((path) => ({
        kind: 'route' as const,
        path: path.slice(1),
        file: './web/openapi.web.tsx',
      })),
      ...docsPaths.map((path) => ({
        kind: 'route' as const,
        path: path.slice(1),
        file: './web/docs.web.tsx',
      })),
      ...blogPaths.map((path) => ({
        kind: 'route' as const,
        path: path.slice(1),
        file: './web/blog.web.tsx',
      })),
      { kind: 'route' as const, path: 'pricing', file: './web/pricing.web.tsx' },
      { kind: 'route' as const, path: 'downloads', file: './web/downloads.web.tsx' },
    ],
  },
] satisfies RouteConfig
