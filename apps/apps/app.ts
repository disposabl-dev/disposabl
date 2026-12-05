import type { Answer, Result, Sources } from './app.contract.d.ts';
import { authGrants, authSources, setAuthTokenListener } from './auth';
import { appSources } from './app-sources';
import { legalDocuments } from './legal-content';
import { onboardingSources } from './onboarding';
import { convex } from '@exact/convex';
import { getFunctionName, makeFunctionReference } from 'convex/server';
import { convexToJson, jsonToConvex } from 'convex/values';

declare global {
  var exactPlatformWeb: boolean | undefined;
  function submitMcpConsent(request: string, decision: string, userCode: string): void;
}

const origin = import.meta.env.CONVEX_ORIGIN;
export const grants = `net.websocket ${origin}\n${authGrants}
net.fetch https://itunes.apple.com`;

const client = convex(origin, { getFunctionName, convexToJson, jsonToConvex });
setAuthTokenListener(token => client.setAuth(token));
const getFeatures = makeFunctionReference<'query', Record<string, never>, Omit<Result<'loadAppFeatures'>, 'ready'>>('app:features');

function webRequest(path: string, body?: object) {
  if (exactHost() !== 'web') throw new Error('Requires the web app');
  const headers = new Headers({ 'X-Exact-Auth': '1' });
  if (body) headers.set('Content-Type', 'application/json');
  return fetch(new URL(path, authCallback()).href, {
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'include',
    redirect: 'error',
  });
}

const sources: Sources = {
  ...authSources,
  ...appSources(client),
  ...onboardingSources,
  loadMcpConsent: async ([id]) => {
    const response = await webRequest(`/api/mcp/consent?request=${encodeURIComponent(id)}`);
    if (!response.ok) throw new Error('Could not load consent');
    return response.json();
  },
  decideMcpConsent: ([id, decision, userCode]) => {
    if (exactHost() !== 'web' || typeof submitMcpConsent !== 'function')
      throw new Error('Requires the top-level web app');
    submitMcpConsent(id, decision, userCode);
    return { ok: true };
  },
  legalDocument: ([key]) => legalDocuments[key as keyof typeof legalDocuments] ?? legalDocuments.privacy,
  live: () => client.live(),
  loadAppFeatures: ([rev]) => client.query(rev, getFeatures, {}, flags => {
    const topLevelWeb = exactHost() === 'web' && globalThis.exactPlatformWeb === true;
    return { ready: true, authentication: flags.authentication, consent: topLevelWeb && flags.consent };
  }),
};
export const answer: Answer = (source, args, store, storage, native) =>
  sources[source](args, store, storage, native);
