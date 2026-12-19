import type { RouteConfig } from 'one/routes'
import { accountPaths, changelogPaths, legalPaths } from '@disposabl/kit/routes'

export default [
  { kind: 'dir', prefix: '', directory: './routes' },
  {
    kind: 'layout',
    file: './routes/_layout.web.tsx',
    children: accountPaths.map((path) => ({
      kind: 'route' as const,
      path: path.slice(1),
      file: './routes/index.web.tsx',
    })),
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
    ],
  },
] satisfies RouteConfig
