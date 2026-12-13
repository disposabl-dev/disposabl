import type { RouteConfig } from 'one/routes'
import { webPaths } from '@disposabl/kit/routes'

export default [
  { kind: 'dir', prefix: '', directory: './routes' },
  {
    kind: 'layout',
    file: './routes/_layout.web.tsx',
    children: webPaths.map((path) => ({
      kind: 'route' as const,
      path: path.slice(1),
      file: './routes/index.web.tsx',
    })),
  },
] satisfies RouteConfig
