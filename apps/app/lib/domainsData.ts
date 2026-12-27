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

export function getDemoDomainsPayload(appId: string, appSlug: string): AppDomainsListPayload {
  return {
    appId,
    appSlug,
    defaultUrl: `https://${appSlug}.disposabl.xyz`,
    convexConnected: true,
    domains: [],
  }
}
