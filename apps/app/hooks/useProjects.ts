import { usePaginatedQuery } from 'convex/react'
import type { FunctionReference, PaginationOptions, PaginationResult } from 'convex/server'
import type { Project, Deployment, Preview, Platform, Store, Stage } from '../lib/projects'

export const convexUrl = process.env.VITE_CONVEX_URL || 'https://patient-giraffe-483.convex.cloud'

export const createAppRef = {
  [Symbol.for('functionName')]: 'apps:create',
} as unknown as FunctionReference<
  'mutation',
  'public',
  { name: string; platforms: Platform[] },
  string
>

export const appRef = {
  [Symbol.for('functionName')]: 'apps:get',
} as unknown as FunctionReference<'query', 'public', { appId: string }, Project | null>

export const retryAppRef = {
  [Symbol.for('functionName')]: 'apps:retryProvisioning',
} as unknown as FunctionReference<'mutation', 'public', { appId: string }, null>

function listRef<T, Args extends Record<string, string>>(table: string) {
  return {
    [Symbol.for('functionName')]: table + '/index:list',
  } as unknown as FunctionReference<
    'query',
    'public',
    Args & { paginationOpts: PaginationOptions },
    PaginationResult<T>
  >
}

const apps = listRef<Project, {}>('apps')
const previews = listRef<Preview, { appId: string }>('previews')
const deployments = listRef<Deployment, { appId: string }>('deployments')

export function useApps() {
  return usePaginatedQuery(apps, {}, { initialNumItems: 24 })
}

export function useDeployments(appId: string) {
  const reports = usePaginatedQuery(deployments, { appId }, { initialNumItems: 100 })
  const branches = usePaginatedQuery(previews, { appId }, { initialNumItems: 50 })
  return { reports, branches }
}

export const setStoreStatusRef = {
  [Symbol.for('functionName')]: 'apps/index:setManualStoreStatus',
} as unknown as FunctionReference<
  'mutation',
  'public',
  { appId: string; store: Store; stage: Stage | null },
  null
>
