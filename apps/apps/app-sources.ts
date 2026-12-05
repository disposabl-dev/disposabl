import type { ConvexClient } from '@exact/convex';
import { makeFunctionReference } from 'convex/server';
import type { Sources } from './app.contract.d.ts';
import { loadAppList, type LibraryApp } from './app-list';

type Page = { page: LibraryApp[]; continueCursor: string; isDone: boolean };
const listApps = makeFunctionReference<'query', { paginationOpts: { cursor: string | null; numItems: number } }, Page>('apps/index:list');

export function appSources(client: ConvexClient) {
  return {
    loadApps([rev, order]) {
      return loadAppList(cursor => client.query(rev, listApps, { paginationOpts: { cursor, numItems: 100 } }), order);
    },
  } satisfies Pick<Sources, 'loadApps'>;
}
