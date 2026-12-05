import type { ConvexClient } from '@exact/convex';
import { makeFunctionReference } from 'convex/server';
import type { Sources } from './app.contract.d.ts';
import { callPlatform } from './auth';
import { loadAppList, type LibraryApp } from './app-list';

type Page = { page: LibraryApp[]; continueCursor: string; isDone: boolean };
const listApps = makeFunctionReference<'query', { paginationOpts: { cursor: string | null; numItems: number } }, Page>('apps/index:list');

export function appSources(client: ConvexClient) {
  return {
    loadApps([rev, order]) {
      return loadAppList(cursor => client.query(rev, listApps, { paginationOpts: { cursor, numItems: 100 } }), order);
    },
    async sendPrompt([prompt, model], store) {
      try {
        const result = await callPlatform<{ threadId: string }>('agent/internal:sendMessage', {
          prompt, model: model === 'subq-savant-1.4' ? 'subq-savant-1.4' : 'codex',
        }, store);
        return { thread: result.threadId, error: '' };
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        if (message === 'SIGN_IN_REQUIRED') return { thread: '', error: 'sign-in' };
        return { thread: '', error: message === 'AGENT_BUSY' ? 'busy' : 'send' };
      }
    },
  } satisfies Pick<Sources, 'loadApps' | 'sendPrompt'>;
}
