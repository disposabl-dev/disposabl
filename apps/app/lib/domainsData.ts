export type DomainRoutingMode = 'convex' | 'gateway'
export type DomainSource = 'purchased' | 'external'
export type DomainStatus = 'purchasing' | 'pending_dns' | 'active' | 'error'
export type ConvexSyncStatus =
  'synced' | 'pending_verification' | 'pro_plan_required' | 'not_connected' | 'error'

export type DomainDnsRecord = {
  type: 'CNAME' | 'A' | 'ALIAS' | 'TXT'
  host: string
  name: string
  value: string
  purpose: 'routing' | 'verification' | 'ssl'
  verified: boolean
  observed?: string
}

export type AppDomainItem = {
  _id: string
  appId: string
  hostname: string
  apexDomain: string
  isApex: boolean
  url: string
  routingMode: DomainRoutingMode
  source: DomainSource
  isPrimary: boolean
  status: DomainStatus
  statusSummary: string
  convexSyncStatus: ConvexSyncStatus
  convexPlanNote?: string
  dnsRecords: DomainDnsRecord[]
  errorMessage?: string
  checkoutUrl?: string
  verifiedAt?: number
  convexVerifiedAt?: number
  lastCheckedAt?: number
  createdAt: number
  updatedAt: number
}

export type DomainRateLimit = {
  remaining: number
  limit: number
  dailyRemaining: number
  dailyLimit: number
  resetAt: number
}

export type AppDomainsListPayload = {
  appId: string
  appSlug: string
  defaultUrl: string
  convexConnected: boolean
  registrarReady: boolean
  domains: AppDomainItem[]
  rateLimit: DomainRateLimit
}

export type DomainSearchOption = {
  domain: string
  tld: string
  available: 'available' | 'taken' | 'premium' | 'unknown'
  priceCents: number | null
  renewalPriceCents: number | null
  currency: 'USD'
  premium: boolean
  source: 'porkbun' | 'rdap' | 'dns'
  purchasable: boolean
}

export type DomainSearchResponse = {
  query: string
  results: DomainSearchOption[]
  rateLimit: DomainRateLimit
  pricingSource: 'porkbun_live' | 'fallback'
  availabilitySource: 'porkbun' | 'rdap'
  registrarReady: boolean
}

export type DomainBuyResponse = {
  domain: AppDomainItem
  purchased: boolean
  dnsAutoConfigured: boolean
  checkoutRequired: boolean
  checkoutUrl?: string
  priceCents: number | null
  message: string
}

export type DomainRefreshResponse = {
  appId: string
  domains: AppDomainItem[]
  convexDomains: Array<{
    domain: string
    deploymentName: string
    requestDestination: 'convexSite' | 'convexCloud'
    verified: boolean
    creationTime: number
    verificationTime: number | null
  }>
  convexPlanNote?: string
  refreshedAt: number
}

export function formatDomainPrice(cents: number | null): string {
  if (cents === null || !Number.isFinite(cents)) return 'Price at checkout'
  return `$${(cents / 100).toFixed(2)}`
}

export function domainStatusMeta(status: DomainStatus): {
  label: string
  tone: 'emerald' | 'amber' | 'blue' | 'error' | 'neutral'
} {
  switch (status) {
    case 'active':
      return { label: 'Active', tone: 'emerald' }
    case 'pending_dns':
      return { label: 'DNS pending', tone: 'amber' }
    case 'purchasing':
      return { label: 'Purchasing', tone: 'blue' }
    case 'error':
      return { label: 'Needs fix', tone: 'error' }
  }
}

export function routingLabel(mode: DomainRoutingMode): string {
  return mode === 'convex' ? 'Convex' : 'Free Edge'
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
  { tld: 'com', regCents: 1108, renewCents: 1108 },
  { tld: 'app', regCents: 1408, renewCents: 1408 },
  { tld: 'dev', regCents: 1208, renewCents: 1208 },
  { tld: 'ai', regCents: 7408, renewCents: 7408 },
  { tld: 'io', regCents: 3908, renewCents: 3908 },
  { tld: 'xyz', regCents: 208, renewCents: 1308 },
  { tld: 'co', regCents: 1108, renewCents: 2508 },
  { tld: 'org', regCents: 1074, renewCents: 1074 },
]

function buildInitialDemoDomains(appId: string, appSlug: string): AppDomainItem[] {
  if (appId === 'sample_pocket_chef') {
    return [
      {
        _id: 'dom_demo_pc_1',
        appId,
        hostname: 'pocketchef.app',
        apexDomain: 'pocketchef.app',
        isApex: true,
        url: 'https://pocketchef.app',
        routingMode: 'gateway',
        source: 'purchased',
        isPrimary: true,
        status: 'active',
        statusSummary: 'Active via Free Disposabl Edge (HTTPS)',
        convexSyncStatus: 'pro_plan_required',
        convexPlanNote:
          'Convex custom domains require Convex Pro. Routed free via Disposabl Edge — upgrade Convex anytime to sync natively.',
        dnsRecords: [
          {
            type: 'ALIAS',
            host: '@',
            name: 'pocketchef.app',
            value: 'pocket-chef.disposabl.xyz',
            purpose: 'routing',
            verified: true,
            observed: 'pocket-chef.disposabl.xyz',
          },
          {
            type: 'TXT',
            host: '_disposabl',
            name: '_disposabl.pocketchef.app',
            value: 'disposabl-verify=8a9c41ef72b0',
            purpose: 'verification',
            verified: true,
            observed: 'disposabl-verify=8a9c41ef72b0',
          },
        ],
        verifiedAt: DEMO_NOW - 7_200_000,
        lastCheckedAt: DEMO_NOW - 300_000,
        createdAt: DEMO_NOW - 86_400_000,
        updatedAt: DEMO_NOW - 300_000,
      },
      {
        _id: 'dom_demo_pc_2',
        appId,
        hostname: 'recipes.pocketchef.app',
        apexDomain: 'pocketchef.app',
        isApex: false,
        url: 'https://recipes.pocketchef.app',
        routingMode: 'convex',
        source: 'external',
        isPrimary: false,
        status: 'pending_dns',
        statusSummary: 'Waiting for DNS · Point CNAME to pocket-chef.convex.site',
        convexSyncStatus: 'pending_verification',
        dnsRecords: [
          {
            type: 'CNAME',
            host: 'recipes',
            name: 'recipes.pocketchef.app',
            value: 'pocket-chef.convex.site',
            purpose: 'routing',
            verified: false,
          },
        ],
        lastCheckedAt: DEMO_NOW - 600_000,
        createdAt: DEMO_NOW - 3_600_000,
        updatedAt: DEMO_NOW - 600_000,
      },
    ]
  }
  if (appId === 'sample_neon_drift') {
    return [
      {
        _id: 'dom_demo_nd_1',
        appId,
        hostname: 'play.neondrift.gg',
        apexDomain: 'neondrift.gg',
        isApex: false,
        url: 'https://play.neondrift.gg',
        routingMode: 'convex',
        source: 'external',
        isPrimary: true,
        status: 'active',
        statusSummary: 'Active via Convex Custom Domain',
        convexSyncStatus: 'synced',
        dnsRecords: [
          {
            type: 'CNAME',
            host: 'play',
            name: 'play.neondrift.gg',
            value: 'neon-drift.convex.site',
            purpose: 'routing',
            verified: true,
            observed: 'neon-drift.convex.site',
          },
        ],
        verifiedAt: DEMO_NOW - 14_400_000,
        convexVerifiedAt: DEMO_NOW - 14_400_000,
        lastCheckedAt: DEMO_NOW - 1_200_000,
        createdAt: DEMO_NOW - 172_800_000,
        updatedAt: DEMO_NOW - 1_200_000,
      },
    ]
  }
  void appSlug
  return []
}

const demoDomainsByApp = new Map<string, AppDomainItem[]>()
let demoSearchRemaining = 12
let demoDailyRemaining = 60

export function getDemoDomainsPayload(appId: string, appSlug: string): AppDomainsListPayload {
  if (!demoDomainsByApp.has(appId)) {
    demoDomainsByApp.set(appId, buildInitialDemoDomains(appId, appSlug))
  }
  return {
    appId,
    appSlug,
    defaultUrl: `https://${appSlug}.disposabl.xyz`,
    convexConnected: true,
    registrarReady: true,
    domains: [...(demoDomainsByApp.get(appId) ?? [])],
    rateLimit: {
      remaining: demoSearchRemaining,
      limit: 12,
      dailyRemaining: demoDailyRemaining,
      dailyLimit: 60,
      resetAt: Date.now() + 600_000,
    },
  }
}

export function demoSearchDomains(query: string): DomainSearchResponse {
  if (demoSearchRemaining <= 0) {
    throw new Error('Domain search rate limit reached (12 per 10 min). Try again shortly.')
  }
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
  demoSearchRemaining = Math.max(0, demoSearchRemaining - 1)
  demoDailyRemaining = Math.max(0, demoDailyRemaining - 1)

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
      source: 'rdap',
      purchasable: available === 'available',
    }
  })

  return {
    query: query.trim(),
    results,
    rateLimit: {
      remaining: demoSearchRemaining,
      limit: 12,
      dailyRemaining: demoDailyRemaining,
      dailyLimit: 60,
      resetAt: Date.now() + 600_000,
    },
    pricingSource: 'porkbun_live',
    availabilitySource: 'rdap',
    registrarReady: true,
  }
}

export function demoConnectDomain(
  appId: string,
  appSlug: string,
  rawDomain: string,
  routingMode: DomainRoutingMode = 'gateway',
): AppDomainItem {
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
  const subdomain = isApex ? '' : labels.slice(0, -2).join('.')
  const list = [...(demoDomainsByApp.get(appId) ?? buildInitialDemoDomains(appId, appSlug))]
  const existing = list.find((d) => d.hostname === hostname)
  if (existing) return existing

  const now = Date.now()
  const item: AppDomainItem = {
    _id: `dom_demo_${now}`,
    appId,
    hostname,
    apexDomain,
    isApex,
    url: `https://${hostname}`,
    routingMode,
    source: 'external',
    isPrimary: list.length === 0,
    status: 'pending_dns',
    statusSummary:
      routingMode === 'convex'
        ? `Waiting for DNS · Point ${isApex ? 'ALIAS' : 'CNAME'} to ${appSlug}.convex.site`
        : `Waiting for DNS · Add ${isApex ? 'ALIAS' : 'CNAME'} and TXT records`,
    convexSyncStatus: routingMode === 'convex' ? 'pending_verification' : 'pro_plan_required',
    convexPlanNote:
      routingMode === 'gateway'
        ? 'Routed free via Disposabl Edge (no Convex Pro plan required).'
        : undefined,
    dnsRecords:
      routingMode === 'convex'
        ? [
            {
              type: isApex ? 'ALIAS' : 'CNAME',
              host: isApex ? '@' : subdomain,
              name: hostname,
              value: `${appSlug}.convex.site`,
              purpose: 'routing',
              verified: false,
            },
          ]
        : [
            {
              type: isApex ? 'ALIAS' : 'CNAME',
              host: isApex ? '@' : subdomain,
              name: hostname,
              value: `${appSlug}.disposabl.xyz`,
              purpose: 'routing',
              verified: false,
            },
            {
              type: 'TXT',
              host: isApex ? '_disposabl' : `_disposabl.${subdomain}`,
              name: `_disposabl.${hostname}`,
              value: `disposabl-verify=demo${String(now).slice(-8)}`,
              purpose: 'verification',
              verified: false,
            },
          ],
    lastCheckedAt: now,
    createdAt: now,
    updatedAt: now,
  }
  demoDomainsByApp.set(appId, [item, ...list])
  return item
}

export function demoBuyDomain(
  appId: string,
  appSlug: string,
  domain: string,
  priceCents: number | null,
): DomainBuyResponse {
  const hostname = domain.trim().toLowerCase()
  const list = [...(demoDomainsByApp.get(appId) ?? buildInitialDemoDomains(appId, appSlug))]
  const now = Date.now()
  const item: AppDomainItem = {
    _id: `dom_buy_${now}`,
    appId,
    hostname,
    apexDomain: hostname,
    isApex: true,
    url: `https://${hostname}`,
    routingMode: 'gateway',
    source: 'purchased',
    isPrimary: list.length === 0,
    status: 'active',
    statusSummary: 'Purchased & auto-connected via Free Disposabl Edge',
    convexSyncStatus: 'pro_plan_required',
    convexPlanNote:
      'Routed free via Disposabl Edge — upgrade Convex to Pro anytime to sync natively.',
    dnsRecords: [
      {
        type: 'ALIAS',
        host: '@',
        name: hostname,
        value: `${appSlug}.disposabl.xyz`,
        purpose: 'routing',
        verified: true,
        observed: `${appSlug}.disposabl.xyz`,
      },
      {
        type: 'TXT',
        host: '_disposabl',
        name: `_disposabl.${hostname}`,
        value: `disposabl-verify=auto${String(now).slice(-8)}`,
        purpose: 'verification',
        verified: true,
        observed: `disposabl-verify=auto${String(now).slice(-8)}`,
      },
    ],
    verifiedAt: now,
    lastCheckedAt: now,
    createdAt: now,
    updatedAt: now,
  }
  demoDomainsByApp.set(appId, [item, ...list.filter((d) => d.hostname !== hostname)])
  return {
    domain: item,
    purchased: true,
    dnsAutoConfigured: true,
    checkoutRequired: false,
    priceCents,
    message: `Purchased ${hostname} and connected it automatically.`,
  }
}

export function demoRefreshDomains(
  appId: string,
  appSlug: string,
  domainId?: string,
): DomainRefreshResponse {
  const list = [...(demoDomainsByApp.get(appId) ?? buildInitialDemoDomains(appId, appSlug))]
  const now = Date.now()
  const updated = list.map((d) => {
    if (domainId && d._id !== domainId) return d
    if (d.status === 'pending_dns') {
      return {
        ...d,
        status: 'active' as const,
        statusSummary:
          d.routingMode === 'convex'
            ? 'Active via Convex Custom Domain'
            : 'Active via Free Disposabl Edge (HTTPS)',
        convexSyncStatus: d.routingMode === 'convex' ? ('synced' as const) : d.convexSyncStatus,
        dnsRecords: d.dnsRecords.map((r) => ({ ...r, verified: true, observed: r.value })),
        verifiedAt: now,
        convexVerifiedAt: d.routingMode === 'convex' ? now : d.convexVerifiedAt,
        lastCheckedAt: now,
        updatedAt: now,
      }
    }
    return { ...d, lastCheckedAt: now, updatedAt: now }
  })
  demoDomainsByApp.set(appId, updated)
  return {
    appId,
    domains: updated,
    convexDomains: updated
      .filter((d) => d.routingMode === 'convex')
      .map((d) => ({
        domain: d.hostname,
        deploymentName: appSlug,
        requestDestination: 'convexSite' as const,
        verified: d.status === 'active',
        creationTime: d.createdAt,
        verificationTime: d.convexVerifiedAt ?? null,
      })),
    refreshedAt: now,
  }
}

export function demoSetPrimaryDomain(appId: string, domainId: string): AppDomainItem[] {
  const list = [...(demoDomainsByApp.get(appId) ?? [])]
  const next = list
    .map((d) => ({ ...d, isPrimary: d._id === domainId }))
    .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || b.createdAt - a.createdAt)
  demoDomainsByApp.set(appId, next)
  return next
}

export function demoRemoveDomain(appId: string, domainId: string): AppDomainItem[] {
  const list = [...(demoDomainsByApp.get(appId) ?? [])].filter((d) => d._id !== domainId)
  if (list.length > 0 && !list.some((d) => d.isPrimary)) {
    const first = list[0]
    if (first) list[0] = { ...first, isPrimary: true }
  }
  demoDomainsByApp.set(appId, list)
  return list
}
