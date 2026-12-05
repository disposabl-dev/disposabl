import type { Result, Sources } from './app.contract.d.ts';
import { appRequest, callPlatform } from './auth';

type Connections = {
  github: { connected: boolean; owner?: string };
  convex: { connected: boolean; teamId?: number };
};

const providers = {
  github: 'connections/github/internal',
  convex: 'connections/convex/internal',
} as const;

function providerOperation(provider: string, operation: 'connect' | 'disconnect') {
  if (provider !== 'github' && provider !== 'convex') throw new Error('Unsupported connection');
  return `${providers[provider]}:${operation}`;
}

export const onboardingSources = {
  async loadBilling(_, store) {
    return appRequest<Result<'loadBilling'>>({ operation: 'status' }, store, undefined, 'billing');
  },
  async beginCheckout([offer, cents], store) {
    return appRequest<Result<'beginCheckout'>>({
      operation: 'checkout',
      offer,
      requestId: crypto.randomUUID(),
      ...(exactHost() === 'native' ? { platform: 'desktop' } : {}),
      ...(offer === 'topup' ? { amountCents: cents } : {}),
    }, store, undefined, 'billing');
  },
  async loadConnections(_, store) {
    const result = await callPlatform<Connections>('connections/internal:status', {}, store);
    return {
      github: result.github.connected,
      githubAccount: result.github.owner ?? '',
      convex: result.convex.connected,
      convexAccount: result.convex.teamId === undefined ? '' : String(result.convex.teamId),
    };
  },
  async requestConnection([provider], store) {
    return callPlatform<Result<'requestConnection'>>(providerOperation(provider, 'connect'), {}, store);
  },
  async endConnection([provider], store) {
    await callPlatform(providerOperation(provider, 'disconnect'), {}, store);
    return { ok: true };
  },
} satisfies Pick<Sources,
  'loadBilling' | 'beginCheckout' | 'loadConnections' | 'requestConnection' | 'endConnection'
>;
