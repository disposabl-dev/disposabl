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

export const formatDomainPrice = (cents: number | null) =>
  cents === null || !Number.isFinite(cents)
    ? 'Price at Cloudflare'
    : `$${(cents / 100).toFixed(2)}/yr`

export const domainStatusMeta = (
  status: DomainStatus,
): { label: string; tone: 'emerald' | 'amber' } =>
  status === 'verified'
    ? { label: 'Verified', tone: 'emerald' }
    : { label: 'Unverified', tone: 'amber' }

export const getDemoDomainsPayload = (appId: string, appSlug: string): AppDomainsListPayload => ({
  appId,
  appSlug,
  defaultUrl: `https://${appSlug}.disposabl.xyz`,
  convexConnected: true,
  domains: [],
})
