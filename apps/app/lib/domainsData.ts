export type DomainStatus = 'unverified' | 'verified'

export type DomainDnsRecord = {
  type: 'CNAME' | 'TXT'
  name: string
  host: string
  value: string
  verified: boolean
}

export type AppDomainItem = {
  domainId: string
  appId: string
  domain: string
  apexDomain: string
  isApex: boolean
  url: string
  status: DomainStatus
  records: DomainDnsRecord[]
  dnsAutoConfigured?: boolean
  verifiedAt?: number
  lastCheckedAt: number
  createdAt: number
}

export type AppDomainsListPayload = {
  appId: string
  appSlug: string
  defaultUrl: string
  convexConnected: boolean
  cloudflareConnected?: boolean
  domains: AppDomainItem[]
}

export type DomainSearchOption = {
  domain: string
  tld: string
  available: 'available' | 'taken' | 'premium' | 'unknown'
  priceCents: number | null
  renewalPriceCents: number | null
  currency: 'USD'
  premium: boolean
  purchasable: boolean
  buyUrl: string
}

export type DomainSearchResponse = {
  query: string
  provider: 'cloudflare' | 'rdap'
  buyUrl: string
  cloudflareConnected?: boolean
  results: DomainSearchOption[]
}

export const CLOUDFLARE_BUY_URL = 'https://dash.cloudflare.com/?to=/:account/domains/register'

export function formatDomainPrice(cents: number | null): string {
  if (cents === null || !Number.isFinite(cents)) return 'Price at Cloudflare'
  return `$${(cents / 100).toFixed(2)}/yr`
}

export function domainStatusMeta(status: DomainStatus): {
  label: string
  tone: 'emerald' | 'amber'
} {
  return status === 'verified'
    ? { label: 'Verified', tone: 'emerald' }
    : { label: 'Unverified', tone: 'amber' }
}

// ---------------------------------------------------------------------------
// Interactive Demo Store (for live unauthenticated previews & One UI tests)
// ---------------------------------------------------------------------------

const DEMO_NOW = 1_765_800_000_000

const DEMO_TLD_PRICES: ReadonlyArray<{
  tld: string
  regCents: number
  renewCents: number
}> = [
  { tld: 'com', regCents: 1044, renewCents: 1044 },
  { tld: 'app', regCents: 1400, renewCents: 1400 },
  { tld: 'dev', regCents: 1200, renewCents: 1200 },
  { tld: 'ai', regCents: 7000, renewCents: 7000 },
  { tld: 'io', regCents: 3900, renewCents: 3900 },
  { tld: 'xyz', regCents: 1000, renewCents: 1000 },
  { tld: 'co', regCents: 1150, renewCents: 2500 },
  { tld: 'org', regCents: 1011, renewCents: 1011 },
]

function buildDemoRecords(
  hostname: string,
  deploymentName: string,
  verified: boolean,
): DomainDnsRecord[] {
  const labels = hostname.split('.')
  const isApex = labels.length === 2
  const subdomain = isApex ? '' : labels.slice(0, -2).join('.')
  return [
    {
      type: 'CNAME',
      name: hostname,
      host: isApex ? '@' : subdomain,
      value: 'convex.domains',
      verified,
    },
    {
      type: 'TXT',
      name: `_convex_domains.${hostname}`,
      host: isApex ? '_convex_domains' : `_convex_domains.${subdomain}`,
      value: deploymentName,
      verified,
    },
  ]
}

function buildInitialDemoDomains(appId: string, appSlug: string): AppDomainItem[] {
  if (appId === 'sample_snowglobe') {
    return [
      {
        domainId: 'dom_demo_sg_1',
        appId,
        domain: 'snowglobe3d.app',
        apexDomain: 'snowglobe3d.app',
        isApex: true,
        url: 'https://snowglobe3d.app',
        status: 'verified',
        records: buildDemoRecords('snowglobe3d.app', 'cool-snowglobe-321', true),
        verifiedAt: DEMO_NOW - 7_200_000,
        lastCheckedAt: DEMO_NOW - 300_000,
        createdAt: DEMO_NOW - 86_400_000,
      },
      {
        domainId: 'dom_demo_sg_2',
        appId,
        domain: 'gifts.snowglobe3d.app',
        apexDomain: 'snowglobe3d.app',
        isApex: false,
        url: 'https://gifts.snowglobe3d.app',
        status: 'unverified',
        records: buildDemoRecords('gifts.snowglobe3d.app', 'cool-snowglobe-321', false),
        lastCheckedAt: DEMO_NOW - 600_000,
        createdAt: DEMO_NOW - 3_600_000,
      },
    ]
  }
  if (appId === 'sample_neon_drift') {
    return [
      {
        domainId: 'dom_demo_nd_1',
        appId,
        domain: 'play.neondrift.gg',
        apexDomain: 'neondrift.gg',
        isApex: false,
        url: 'https://play.neondrift.gg',
        status: 'verified',
        records: buildDemoRecords('play.neondrift.gg', 'neon-drift-412', true),
        verifiedAt: DEMO_NOW - 14_400_000,
        lastCheckedAt: DEMO_NOW - 1_200_000,
        createdAt: DEMO_NOW - 172_800_000,
      },
    ]
  }
  void appSlug
  return []
}

const demoDomainsByApp = new Map<string, AppDomainItem[]>()

export function getDemoDomainsPayload(appId: string, appSlug: string): AppDomainsListPayload {
  if (!demoDomainsByApp.has(appId)) {
    demoDomainsByApp.set(appId, buildInitialDemoDomains(appId, appSlug))
  }
  return {
    appId,
    appSlug,
    defaultUrl: `https://${appSlug}.disposabl.xyz`,
    convexConnected: true,
    domains: [...(demoDomainsByApp.get(appId) ?? [])],
  }
}

export function demoSearchDomains(query: string): DomainSearchResponse {
  const clean = query
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split(/[/?#]/, 1)[0]
    ?.replace(/^www\./, '')
    .replace(/\.[a-z]{2,24}$/, '')
    .replace(/[^a-z0-9-]+/g, '')
    .slice(0, 40)
  if (!clean) throw new Error('Enter a name or domain to search.')

  const results: DomainSearchOption[] = DEMO_TLD_PRICES.map((entry, idx) => {
    const taken = idx === 0 && clean.length <= 10
    const available = taken ? 'taken' : 'available'
    return {
      domain: `${clean}.${entry.tld}`,
      tld: entry.tld,
      available,
      priceCents: entry.regCents,
      renewalPriceCents: entry.renewCents,
      currency: 'USD',
      premium: false,
      purchasable: available === 'available',
      buyUrl: CLOUDFLARE_BUY_URL,
    }
  })

  return {
    query: query.trim(),
    provider: 'cloudflare',
    buyUrl: CLOUDFLARE_BUY_URL,
    results,
  }
}

export function demoLinkDomain(appId: string, appSlug: string, rawDomain: string): AppDomainItem {
  const hostname = rawDomain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split(/[/?#]/, 1)[0]
    ?.replace(/\.+$/, '')
  if (!hostname || !hostname.includes('.')) {
    throw new Error('Enter a valid domain like myapp.com or app.myapp.com.')
  }
  const labels = hostname.split('.')
  const isApex = labels.length === 2
  const apexDomain = labels.slice(-2).join('.')
  const list = [...(demoDomainsByApp.get(appId) ?? buildInitialDemoDomains(appId, appSlug))]
  const now = Date.now()
  const existingIdx = list.findIndex((d) => d.domain === hostname)
  if (existingIdx >= 0) {
    const current = list[existingIdx]!
    if (current.status === 'verified') return current
    const verified: AppDomainItem = {
      ...current,
      status: 'verified',
      records: current.records.map((r) => ({ ...r, verified: true })),
      verifiedAt: now,
      lastCheckedAt: now,
    }
    list[existingIdx] = verified
    demoDomainsByApp.set(appId, list)
    return verified
  }

  const item: AppDomainItem = {
    domainId: `dom_demo_${now}`,
    appId,
    domain: hostname,
    apexDomain,
    isApex,
    url: `https://${hostname}`,
    status: 'unverified',
    records: buildDemoRecords(hostname, `${appSlug}-123`, false),
    lastCheckedAt: now,
    createdAt: now,
  }
  demoDomainsByApp.set(appId, [item, ...list])
  return item
}

export function demoRemoveDomain(appId: string, domainId: string): AppDomainItem[] {
  const list = [...(demoDomainsByApp.get(appId) ?? [])]
  const target = list.find((d) => d.domainId === domainId)
  if (target?.status === 'verified') {
    throw new Error('Verified domains cannot be deleted.')
  }
  const next = list.filter((d) => d.domainId !== domainId)
  demoDomainsByApp.set(appId, next)
  return next
}
