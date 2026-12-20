import { useMcpApp } from '@disposabl/kit/client/mcp'
import { useEffect, useState } from 'react'
import {
  domainStatusMeta,
  formatDomainPrice,
  routingLabel,
  type AppDomainItem,
  type AppDomainsListPayload,
  type DomainBuyResponse,
  type DomainRefreshResponse,
  type DomainRoutingMode,
  type DomainSearchResponse,
} from '../../lib/domainsData'
import { formatRelativeTime } from '../../lib/types'
import { Glyph } from '../design/Icons'

type DomainTab = 'domains' | 'buy' | 'connect'

type DomainsViewActions = {
  search: (query: string) => Promise<DomainSearchResponse>
  connect: (domain: string, routingMode?: DomainRoutingMode) => Promise<AppDomainItem>
  buy: (
    domain: string,
    maxPriceCents?: number,
    routingMode?: DomainRoutingMode,
  ) => Promise<DomainBuyResponse>
  refresh: (domainId?: string, syncConvex?: boolean) => Promise<DomainRefreshResponse>
  setPrimary: (domainId: string) => Promise<unknown>
  remove: (domainId: string) => Promise<unknown>
  copyText?: (text: string) => Promise<void> | void
  openUrl?: (url: string) => Promise<void> | void
  notify?: (message: string, tone?: 'success' | 'neutral' | 'error') => void
}

function errorMessage(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'data' in err) {
    const d = (err as { data: unknown }).data
    if (typeof d === 'string' && d.trim()) return d.trim()
  }
  if (err instanceof Error && err.message) return err.message
  return 'Could not complete domain action.'
}

function isListPayload(v: unknown): v is AppDomainsListPayload {
  return (
    typeof v === 'object' &&
    v !== null &&
    'domains' in v &&
    'appId' in v &&
    Array.isArray((v as { domains?: unknown }).domains)
  )
}

function isSearchPayload(v: unknown): v is DomainSearchResponse {
  return (
    typeof v === 'object' &&
    v !== null &&
    'results' in v &&
    'rateLimit' in v &&
    Array.isArray((v as { results?: unknown }).results)
  )
}

function isRefreshPayload(v: unknown): v is DomainRefreshResponse {
  return (
    typeof v === 'object' &&
    v !== null &&
    'domains' in v &&
    'convexDomains' in v &&
    Array.isArray((v as { domains?: unknown }).domains)
  )
}

function isBuyPayload(v: unknown): v is DomainBuyResponse {
  return (
    typeof v === 'object' &&
    v !== null &&
    'domain' in v &&
    'purchased' in v &&
    typeof (v as { domain?: unknown }).domain === 'object'
  )
}

function isDomainItem(v: unknown): v is AppDomainItem {
  return (
    typeof v === 'object' &&
    v !== null &&
    'hostname' in v &&
    'dnsRecords' in v &&
    'routingMode' in v
  )
}

export type DomainsViewProps = {
  appName?: string
  appSlug?: string
  data?: AppDomainsListPayload | null
  initialTab?: DomainTab
  compact?: boolean
  actions?: DomainsViewActions
}

export function DomainsView({
  appName,
  appSlug,
  data: dataProp,
  initialTab = 'domains',
  compact: compactProp,
  actions: actionsProp,
}: DomainsViewProps) {
  const mcp = useMcpApp<
    | AppDomainsListPayload
    | DomainSearchResponse
    | DomainRefreshResponse
    | DomainBuyResponse
    | AppDomainItem
  >()
  const [mcpList, setMcpList] = useState<AppDomainsListPayload | null>(null)
  const [searchResult, setSearchResult] = useState<DomainSearchResponse | null>(null)
  const [tab, setTab] = useState<DomainTab>(initialTab)
  const [searchQuery, setSearchQuery] = useState(() => (appSlug ?? '').replace(/-/g, ''))
  const [connectDomain, setConnectDomain] = useState('')
  const [expandedDnsId, setExpandedDnsId] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [banner, setBanner] = useState<{
    tone: 'emerald' | 'amber' | 'error'
    text: string
    url?: string
  } | null>(null)

  useEffect(() => {
    if (!mcp?.data) return
    const d = mcp.data
    if (isListPayload(d)) {
      setMcpList(d)
    } else if (isSearchPayload(d)) {
      setSearchResult(d)
      setSearchQuery(d.query)
      setTab('buy')
    } else if (isRefreshPayload(d)) {
      setMcpList((prev) => (prev ? { ...prev, domains: d.domains } : prev))
    } else if (isBuyPayload(d)) {
      setBanner({
        tone: d.purchased ? 'emerald' : 'amber',
        text: d.message,
        url: d.checkoutUrl,
      })
      setMcpList((prev) =>
        prev
          ? { ...prev, domains: [d.domain, ...prev.domains.filter((x) => x._id !== d.domain._id)] }
          : prev,
      )
      setExpandedDnsId(d.domain._id)
      setTab('domains')
    } else if (isDomainItem(d)) {
      setMcpList((prev) =>
        prev ? { ...prev, domains: [d, ...prev.domains.filter((x) => x._id !== d._id)] } : prev,
      )
      setExpandedDnsId(d._id)
      setTab('domains')
    }
  }, [mcp?.data])

  const payload = dataProp ?? mcpList
  const compact = compactProp ?? Boolean(mcp)
  const domains = payload?.domains ?? []
  const rateLimit = searchResult?.rateLimit ?? payload?.rateLimit
  const resolvedAppId = payload?.appId
  const defaultUrl =
    payload?.defaultUrl ?? (appSlug ? `https://${appSlug}.disposabl.xyz` : undefined)

  const copy = async (text: string, label = 'Copied') => {
    if (actionsProp?.copyText) {
      await actionsProp.copyText(text)
    }
    actionsProp?.notify?.(label, 'success')
  }

  const openUrl = (url: string) => {
    if (actionsProp?.openUrl) {
      void actionsProp.openUrl(url)
    } else if (mcp) {
      mcp.openLink(url)
    }
  }

  const handleSearch = async () => {
    const q = searchQuery.trim()
    if (!q || busyKey) return
    setBusyKey('search')
    setBanner(null)
    try {
      if (actionsProp) {
        const res = await actionsProp.search(q)
        setSearchResult(res)
      } else if (mcp) {
        await mcp.callTool('domains_search', { query: q })
      }
    } catch (err) {
      setBanner({ tone: 'error', text: errorMessage(err) })
    } finally {
      setBusyKey(null)
    }
  }

  const handleBuy = async (domain: string, priceCents: number | null) => {
    if (busyKey) return
    setBusyKey(`buy:${domain}`)
    setBanner(null)
    const maxPriceCents = priceCents ? Math.max(priceCents + 200, 2500) : 2500
    try {
      if (actionsProp) {
        const res = await actionsProp.buy(domain, maxPriceCents)
        setBanner({
          tone: res.purchased ? 'emerald' : 'amber',
          text: res.message,
          url: res.checkoutUrl,
        })
        setExpandedDnsId(res.domain._id)
        setTab('domains')
        actionsProp.notify?.(
          res.purchased ? `${domain} bought & connected` : `${domain} reserved`,
          res.purchased ? 'success' : 'neutral',
        )
      } else if (mcp && resolvedAppId) {
        await mcp.callTool('domains_buy', {
          appId: resolvedAppId,
          domain,
          maxPriceCents,
        })
      }
    } catch (err) {
      setBanner({ tone: 'error', text: errorMessage(err) })
    } finally {
      setBusyKey(null)
    }
  }

  const handleConnect = async () => {
    const target = connectDomain.trim()
    if (!target || busyKey) return
    setBusyKey('connect')
    setBanner(null)
    try {
      if (actionsProp) {
        const created = await actionsProp.connect(target)
        setConnectDomain('')
        setExpandedDnsId(created._id)
        setTab('domains')
        setBanner({
          tone: created.status === 'active' ? 'emerald' : 'amber',
          text:
            created.status === 'active'
              ? `${created.hostname} is live.`
              : `${created.hostname} connected. ${created.statusSummary}`,
        })
        actionsProp.notify?.(`Connected ${created.hostname}`, 'success')
      } else if (mcp && resolvedAppId) {
        await mcp.callTool('domains_connect', { appId: resolvedAppId, domain: target })
        setConnectDomain('')
      }
    } catch (err) {
      setBanner({ tone: 'error', text: errorMessage(err) })
    } finally {
      setBusyKey(null)
    }
  }

  const handleRefresh = async (domainId?: string, syncConvex = false) => {
    if (busyKey) return
    setBusyKey(domainId ? `refresh:${domainId}` : 'refresh:all')
    setBanner(null)
    try {
      if (actionsProp) {
        const res = await actionsProp.refresh(domainId, syncConvex)
        const activeCount = res.domains.filter((d) => d.status === 'active').length
        setBanner({
          tone: activeCount > 0 ? 'emerald' : 'amber',
          text:
            res.convexPlanNote ??
            `Refreshed ${res.domains.length} domain${res.domains.length === 1 ? '' : 's'} (${activeCount} active).`,
        })
        actionsProp.notify?.('Domains refreshed', 'success')
      } else if (mcp && resolvedAppId) {
        await mcp.callTool('domains_refresh', {
          appId: resolvedAppId,
          ...(domainId ? { domainId } : {}),
          ...(syncConvex ? { syncConvex: true } : {}),
        })
      }
    } catch (err) {
      setBanner({ tone: 'error', text: errorMessage(err) })
    } finally {
      setBusyKey(null)
    }
  }

  const handleSetPrimary = async (domainId: string) => {
    if (busyKey) return
    setBusyKey(`primary:${domainId}`)
    try {
      if (actionsProp) {
        await actionsProp.setPrimary(domainId)
        actionsProp.notify?.('Updated primary domain', 'success')
      } else if (mcp && resolvedAppId) {
        await mcp.callTool('domains_setPrimary', { appId: resolvedAppId, domainId })
      }
    } catch (err) {
      setBanner({ tone: 'error', text: errorMessage(err) })
    } finally {
      setBusyKey(null)
    }
  }

  const handleRemove = async (domainId: string, hostname: string) => {
    if (busyKey) return
    setBusyKey(`remove:${domainId}`)
    setBanner(null)
    try {
      if (actionsProp) {
        await actionsProp.remove(domainId)
        actionsProp.notify?.(`Removed ${hostname}`, 'neutral')
      } else if (mcp && resolvedAppId) {
        await mcp.callTool('domains_remove', { appId: resolvedAppId, domainId })
      }
    } catch (err) {
      setBanner({ tone: 'error', text: errorMessage(err) })
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <div className={`ds-col ds-domain-view${compact ? ' is-compact' : ''}`} style={{ gap: 12 }}>
      {compact ? (
        <div className="ds-row-between">
          <div className="ds-row" style={{ gap: 8 }}>
            <Glyph name="globe" size={16} color="var(--ds-ink)" />
            <span style={{ fontSize: 15, fontWeight: 650, color: 'var(--ds-ink)' }}>
              {appName ? `${appName} Domains` : 'Domains'}
            </span>
          </div>
          {domains.length > 0 ? (
            <button
              type="button"
              className="ds-btn ds-secondary-pill ds-pill-sm"
              disabled={busyKey !== null}
              onClick={() => void handleRefresh()}
            >
              <Glyph name="refresh" size={12.5} />
              <span>{busyKey === 'refresh:all' ? 'Refreshing…' : 'Refresh'}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="ds-domain-seg" role="group" aria-label="Domain actions">
        {(
          [
            { id: 'domains', label: `Connected${domains.length ? ` (${domains.length})` : ''}` },
            { id: 'buy', label: 'Search & Buy' },
            { id: 'connect', label: 'Connect Existing' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={tab === item.id}
            className={`ds-btn ds-domain-tab${tab === item.id ? ' is-active' : ''}`}
            onClick={() => {
              setTab(item.id)
              setBanner(null)
            }}
          >
            <span>{item.label}</span>
          </button>
        ))}
      </div>

      {banner ? (
        <div role="status" className={`ds-publish-callout is-${banner.tone}`}>
          <Glyph
            name={banner.tone === 'emerald' ? 'check' : banner.tone === 'error' ? 'alert' : 'info'}
            size={14}
          />
          <span style={{ flex: 1, minWidth: 0 }}>{banner.text}</span>
          {banner.url ? (
            <button
              type="button"
              className="ds-btn ds-secondary-pill ds-pill-sm"
              onClick={() => openUrl(banner.url!)}
            >
              <span>Checkout</span>
              <Glyph name="external" size={11.5} />
            </button>
          ) : null}
        </div>
      ) : null}

      {tab === 'domains' ? (
        <div className="ds-col" style={{ gap: 10 }}>
          {defaultUrl ? (
            <div className="ds-domain-default-row">
              <div className="ds-col" style={{ gap: 2, minWidth: 0, flex: 1 }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--ds-ink-muted)' }}>
                  Default Address
                </span>
                <span
                  className="ds-mono ds-truncate"
                  style={{ fontSize: 12.5, color: 'var(--ds-ink)' }}
                >
                  {defaultUrl.replace(/^https?:\/\//, '')}
                </span>
              </div>
              <div className="ds-row" style={{ gap: 4, flexShrink: 0 }}>
                <span className="ds-publish-pill is-emerald">Free</span>
                <button
                  type="button"
                  className="ds-btn ds-ghost-icon ds-icon-30"
                  aria-label="Copy default address"
                  onClick={() => void copy(defaultUrl, 'Address copied')}
                >
                  <Glyph name="copy" size={13.5} />
                </button>
              </div>
            </div>
          ) : null}

          {domains.length === 0 ? (
            <div className="ds-publish-card" style={{ alignItems: 'center', padding: '20px 14px' }}>
              <Glyph name="globe" size={22} color="var(--ds-ink-muted)" />
              <div style={{ fontSize: 14, fontWeight: 620, color: 'var(--ds-ink)' }}>
                No custom domain yet
              </div>
              <div
                style={{
                  fontSize: 12.5,
                  color: 'var(--ds-ink-secondary)',
                  textAlign: 'center',
                  maxWidth: 300,
                }}
              >
                Buy a domain with auto-connect or attach one you already own for free.
              </div>
              <div className="ds-row" style={{ gap: 8, marginTop: 4 }}>
                <button
                  type="button"
                  className="ds-btn ds-primary-pill ds-pill-sm"
                  onClick={() => setTab('buy')}
                >
                  <Glyph name="search" size={13} />
                  <span>Buy a domain</span>
                </button>
                <button
                  type="button"
                  className="ds-btn ds-secondary-pill ds-pill-sm"
                  onClick={() => setTab('connect')}
                >
                  <Glyph name="plug" size={13} />
                  <span>Connect existing</span>
                </button>
              </div>
            </div>
          ) : (
            domains.map((dom) => {
              const meta = domainStatusMeta(dom.status)
              const dnsOpen = expandedDnsId === dom._id || dom.status === 'pending_dns'
              const isRefreshing = busyKey === `refresh:${dom._id}` || busyKey === 'refresh:all'
              return (
                <div key={dom._id} className="ds-publish-card">
                  <div className="ds-row-between" style={{ gap: 8, alignItems: 'flex-start' }}>
                    <div className="ds-col" style={{ gap: 3, minWidth: 0, flex: 1 }}>
                      <div className="ds-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        <span
                          className="ds-mono ds-truncate"
                          style={{ fontSize: 13.5, fontWeight: 650, color: 'var(--ds-ink)' }}
                        >
                          {dom.hostname}
                        </span>
                        {dom.isPrimary ? (
                          <span className="ds-publish-pill is-blue">Primary</span>
                        ) : null}
                      </div>
                      <span style={{ fontSize: 12, color: 'var(--ds-ink-secondary)' }}>
                        {dom.statusSummary}
                      </span>
                    </div>
                    <div className="ds-row" style={{ gap: 5, flexShrink: 0 }}>
                      <span className={`ds-publish-pill is-${meta.tone}`}>{meta.label}</span>
                      <span className="ds-publish-pill is-neutral">
                        {routingLabel(dom.routingMode)}
                      </span>
                    </div>
                  </div>

                  {dom.convexPlanNote ? (
                    <div
                      style={{
                        fontSize: 11.5,
                        lineHeight: 1.4,
                        color: 'var(--ds-ink-muted)',
                      }}
                    >
                      {dom.convexPlanNote}
                    </div>
                  ) : null}

                  <div className="ds-row-between" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <div className="ds-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="ds-btn ds-secondary-pill ds-pill-sm"
                        aria-label={`Refresh ${dom.hostname}`}
                        disabled={busyKey !== null}
                        onClick={() => void handleRefresh(dom._id, false)}
                      >
                        <Glyph name="refresh" size={12.5} />
                        <span>{isRefreshing ? 'Refreshing…' : 'Refresh'}</span>
                      </button>
                      {dom.dnsRecords.length > 0 ? (
                        <button
                          type="button"
                          className="ds-btn ds-secondary-pill ds-pill-sm"
                          onClick={() =>
                            setExpandedDnsId((cur) => (cur === dom._id ? null : dom._id))
                          }
                        >
                          <span>{dnsOpen ? 'Hide DNS' : 'DNS'}</span>
                        </button>
                      ) : null}
                      {dom.routingMode === 'gateway' && payload?.convexConnected ? (
                        <button
                          type="button"
                          className="ds-btn ds-secondary-pill ds-pill-sm"
                          disabled={busyKey !== null}
                          onClick={() => void handleRefresh(dom._id, true)}
                        >
                          <Glyph name="convex" size={12} />
                          <span>Sync Convex</span>
                        </button>
                      ) : null}
                      {dom.checkoutUrl ? (
                        <button
                          type="button"
                          className="ds-btn ds-primary-pill ds-pill-sm"
                          onClick={() => openUrl(dom.checkoutUrl!)}
                        >
                          <span>Finish Checkout</span>
                          <Glyph name="external" size={11.5} />
                        </button>
                      ) : null}
                    </div>

                    <div className="ds-row" style={{ gap: 4 }}>
                      {!dom.isPrimary ? (
                        <button
                          type="button"
                          className="ds-btn ds-secondary-pill ds-pill-sm"
                          disabled={busyKey !== null}
                          onClick={() => void handleSetPrimary(dom._id)}
                        >
                          <span>Make Primary</span>
                        </button>
                      ) : null}
                      {dom.status === 'active' ? (
                        <button
                          type="button"
                          className="ds-btn ds-ghost-icon ds-icon-30"
                          aria-label={`Open ${dom.hostname}`}
                          onClick={() => openUrl(dom.url)}
                        >
                          <Glyph name="external" size={13.5} />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="ds-btn ds-ghost-icon ds-icon-30"
                        aria-label={`Remove ${dom.hostname}`}
                        disabled={busyKey !== null}
                        onClick={() => void handleRemove(dom._id, dom.hostname)}
                      >
                        <Glyph name="trash" size={13.5} color="var(--ds-error)" />
                      </button>
                    </div>
                  </div>

                  {dnsOpen && dom.dnsRecords.length > 0 ? (
                    <div className="ds-domain-dns-list">
                      {dom.dnsRecords.map((rec, idx) => (
                        <div key={`${rec.type}-${rec.name}-${idx}`} className="ds-domain-dns-row">
                          <div className="ds-row-between" style={{ gap: 6 }}>
                            <div className="ds-row" style={{ gap: 6, minWidth: 0 }}>
                              <span className="ds-domain-dns-type">{rec.type}</span>
                              <span
                                className="ds-mono ds-truncate"
                                style={{ fontSize: 12, color: 'var(--ds-ink)' }}
                              >
                                {rec.host}
                              </span>
                            </div>
                            <span
                              className={`ds-publish-pill is-${rec.verified ? 'emerald' : 'amber'}`}
                            >
                              {rec.verified ? 'Verified' : 'Pending'}
                            </span>
                          </div>
                          <div className="ds-row-between" style={{ gap: 6 }}>
                            <span
                              className="ds-mono ds-truncate"
                              style={{
                                fontSize: 11.5,
                                color: 'var(--ds-ink-secondary)',
                                flex: 1,
                              }}
                            >
                              {rec.value}
                            </span>
                            <button
                              type="button"
                              className="ds-btn ds-ghost-icon ds-icon-30"
                              aria-label={`Copy ${rec.type} value`}
                              onClick={() => void copy(rec.value, `${rec.type} record copied`)}
                            >
                              <Glyph name="copy" size={12.5} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {dom.lastCheckedAt ? (
                    <div style={{ fontSize: 11, color: 'var(--ds-ink-muted)' }}>
                      Checked {formatRelativeTime(dom.lastCheckedAt)}
                    </div>
                  ) : null}
                </div>
              )
            })
          )}
        </div>
      ) : null}

      {tab === 'buy' ? (
        <div className="ds-col" style={{ gap: 10 }}>
          <div className="ds-publish-card">
            <div className="ds-row-between" style={{ gap: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 620, color: 'var(--ds-ink)' }}>
                Find & Buy Domain
              </span>
              {rateLimit ? (
                <span className="ds-publish-pill is-neutral ds-tabular">
                  {rateLimit.remaining}/{rateLimit.limit} searches
                </span>
              ) : null}
            </div>
            <div className="ds-row" style={{ gap: 8 }}>
              <input
                type="text"
                className="ds-publish-input"
                aria-label="Search domain name"
                placeholder="pocketchef or myapp.com"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSearch()
                }}
              />
              <button
                type="button"
                className="ds-btn ds-primary-pill"
                style={{ minHeight: 40, padding: '0 14px', flexShrink: 0 }}
                disabled={!searchQuery.trim() || busyKey !== null}
                onClick={() => void handleSearch()}
              >
                <Glyph name="search" size={14} />
                <span>{busyKey === 'search' ? 'Checking…' : 'Search'}</span>
              </button>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}>
              Buying automatically configures DNS and connects directly to {appName ?? 'your app'}.
            </div>
          </div>

          {searchResult ? (
            <div className="ds-col" style={{ gap: 6 }}>
              {searchResult.results.map((opt) => {
                const isAvail = opt.available === 'available' || opt.available === 'premium'
                const isBuying = busyKey === `buy:${opt.domain}`
                return (
                  <div key={opt.domain} className="ds-domain-result-row">
                    <div className="ds-col" style={{ gap: 2, minWidth: 0, flex: 1 }}>
                      <div className="ds-row" style={{ gap: 6, minWidth: 0 }}>
                        <span
                          className="ds-mono ds-truncate"
                          style={{ fontSize: 13.5, fontWeight: 620, color: 'var(--ds-ink)' }}
                        >
                          {opt.domain}
                        </span>
                        <span
                          className={`ds-publish-pill is-${
                            opt.available === 'available'
                              ? 'emerald'
                              : opt.available === 'premium'
                                ? 'blue'
                                : opt.available === 'taken'
                                  ? 'neutral'
                                  : 'amber'
                          }`}
                        >
                          {opt.available === 'available'
                            ? 'Available'
                            : opt.available === 'premium'
                              ? 'Premium'
                              : opt.available === 'taken'
                                ? 'Taken'
                                : 'Check'}
                        </span>
                      </div>
                      <span
                        className="ds-tabular"
                        style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}
                      >
                        {formatDomainPrice(opt.priceCents)}/yr
                        {opt.renewalPriceCents && opt.renewalPriceCents !== opt.priceCents
                          ? ` · renews ${formatDomainPrice(opt.renewalPriceCents)}/yr`
                          : ''}
                      </span>
                    </div>
                    {isAvail ? (
                      <button
                        type="button"
                        className="ds-btn ds-primary-pill ds-pill-sm"
                        aria-label={`Buy and connect ${opt.domain}`}
                        disabled={busyKey !== null}
                        onClick={() => void handleBuy(opt.domain, opt.priceCents)}
                      >
                        <span>{isBuying ? 'Buying…' : 'Buy & Connect'}</span>
                      </button>
                    ) : opt.available === 'taken' ? (
                      <button
                        type="button"
                        className="ds-btn ds-secondary-pill ds-pill-sm"
                        onClick={() => {
                          setConnectDomain(opt.domain)
                          setTab('connect')
                        }}
                      >
                        <span>Own it? Connect</span>
                      </button>
                    ) : null}
                  </div>
                )
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === 'connect' ? (
        <div className="ds-publish-card">
          <span style={{ fontSize: 13, fontWeight: 620, color: 'var(--ds-ink)' }}>
            Connect Existing Domain
          </span>
          <div style={{ fontSize: 12, lineHeight: 1.45, color: 'var(--ds-ink-secondary)' }}>
            Already own a domain at Cloudflare, Porkbun, Namecheap, or GoDaddy? Enter it below —
            uses Convex Custom Domains on Pro, or Free Disposabl Edge on any plan with zero gating.
          </div>
          <div className="ds-row" style={{ gap: 8 }}>
            <input
              type="text"
              className="ds-publish-input"
              aria-label="Existing domain name"
              placeholder="myapp.com or app.myapp.com"
              value={connectDomain}
              onChange={(e) => setConnectDomain(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleConnect()
              }}
            />
            <button
              type="button"
              className="ds-btn ds-primary-pill"
              style={{ minHeight: 40, padding: '0 14px', flexShrink: 0 }}
              disabled={!connectDomain.trim() || busyKey !== null}
              onClick={() => void handleConnect()}
            >
              <span>{busyKey === 'connect' ? 'Connecting…' : 'Connect'}</span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
