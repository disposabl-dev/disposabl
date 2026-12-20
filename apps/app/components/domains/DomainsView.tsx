import { useMcpApp } from '@disposabl/kit/client/mcp'
import { useEffect, useMemo, useState } from 'react'
import {
  formatDomainPrice,
  routingLabel,
  type AppDomainItem,
  type AppDomainsListPayload,
  type DomainBuyResponse,
  type DomainRefreshResponse,
  type DomainRoutingMode,
  type DomainSearchResponse,
} from '../../lib/domainsData'
import { Glyph } from '../design/Icons'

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

const HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/

function parseTypedDomain(raw: string): { hostname: string | null; isSubdomain: boolean } {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split(/[/?#]/, 1)[0]
    ?.split(':', 1)[0]
    ?.replace(/\.+$/, '')
  if (!cleaned || !HOSTNAME_RE.test(cleaned)) return { hostname: null, isSubdomain: false }
  const labels = cleaned.split('.')
  const tld = labels[labels.length - 1] ?? ''
  if (tld.length < 2 || /^\d+$/.test(tld)) return { hostname: null, isSubdomain: false }
  return { hostname: cleaned, isSubdomain: labels.length >= 3 }
}

function errorMessage(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'data' in err) {
    const d = (err as { data: unknown }).data
    if (typeof d === 'string' && d.trim()) return d.trim()
  }
  if (err instanceof Error && err.message) return err.message
  return 'Could not complete request.'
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

function dotTone(status: AppDomainItem['status']): 'emerald' | 'amber' | 'blue' | 'error' {
  if (status === 'active') return 'emerald'
  if (status === 'pending_dns') return 'amber'
  if (status === 'purchasing') return 'blue'
  return 'error'
}

function shortMeta(dom: AppDomainItem): string {
  const parts: string[] = []
  if (dom.isPrimary) parts.push('Primary')
  parts.push(routingLabel(dom.routingMode))
  if (dom.status === 'pending_dns') parts.push('DNS pending')
  else if (dom.status === 'purchasing') parts.push('Registering')
  else if (dom.status === 'error') parts.push('Action needed')
  return parts.join(' · ')
}

export type DomainsViewProps = {
  appName?: string
  appSlug?: string
  data?: AppDomainsListPayload | null
  compact?: boolean
  actions?: DomainsViewActions
}

export function DomainsView({
  appName,
  appSlug,
  data: dataProp,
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
  const [input, setInput] = useState('')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [notice, setNotice] = useState<{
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
      setInput(d.query)
    } else if (isRefreshPayload(d)) {
      setMcpList((prev) => (prev ? { ...prev, domains: d.domains } : prev))
    } else if (isBuyPayload(d)) {
      setNotice({ tone: d.purchased ? 'emerald' : 'amber', text: d.message, url: d.checkoutUrl })
      setMcpList((prev) =>
        prev
          ? { ...prev, domains: [d.domain, ...prev.domains.filter((x) => x._id !== d.domain._id)] }
          : prev,
      )
      setSearchResult(null)
      setInput('')
      setExpandedId(d.domain.status === 'active' ? null : d.domain._id)
    } else if (isDomainItem(d)) {
      setMcpList((prev) =>
        prev ? { ...prev, domains: [d, ...prev.domains.filter((x) => x._id !== d._id)] } : prev,
      )
      setSearchResult(null)
      setInput('')
      setExpandedId(d._id)
    }
  }, [mcp?.data])

  const payload = dataProp ?? mcpList
  const compact = compactProp ?? Boolean(mcp)
  const domains = payload?.domains ?? []
  const connectedHostnames = useMemo(
    () => new Set(domains.map((d) => d.hostname.toLowerCase())),
    [domains],
  )
  const rateLimit = searchResult?.rateLimit ?? payload?.rateLimit
  const resolvedAppId = payload?.appId
  const defaultUrl =
    payload?.defaultUrl ?? (appSlug ? `https://${appSlug}.disposabl.xyz` : undefined)
  const suggestedBase = (appSlug ?? payload?.appSlug ?? '').replace(/-/g, '')
  const typed = useMemo(() => parseTypedDomain(input), [input])
  const alreadyConnectedTyped = Boolean(typed.hostname && connectedHostnames.has(typed.hostname))
  const directConnectMode = Boolean(typed.hostname && typed.isSubdomain && !alreadyConnectedTyped)

  const copy = async (text: string, label = 'Copied') => {
    if (actionsProp?.copyText) await actionsProp.copyText(text)
    actionsProp?.notify?.(label, 'success')
  }

  const openUrl = (url: string) => {
    if (actionsProp?.openUrl) void actionsProp.openUrl(url)
    else if (mcp) mcp.openLink(url)
  }

  const handleSearch = async (overrideQuery?: string) => {
    const q = (overrideQuery ?? input).trim()
    if (!q || busyKey) return
    if (overrideQuery !== undefined) setInput(overrideQuery)
    setBusyKey('search')
    setNotice(null)
    try {
      if (actionsProp) {
        setSearchResult(await actionsProp.search(q))
      } else if (mcp) {
        await mcp.callTool('domains_search', { query: q })
      }
    } catch (err) {
      setNotice({ tone: 'error', text: errorMessage(err) })
    } finally {
      setBusyKey(null)
    }
  }

  const handleBuy = async (domain: string, priceCents: number | null) => {
    if (busyKey) return
    setBusyKey(`buy:${domain}`)
    setNotice(null)
    const maxPriceCents = priceCents ? Math.max(priceCents + 200, 2500) : 2500
    try {
      if (actionsProp) {
        const res = await actionsProp.buy(domain, maxPriceCents)
        setNotice({
          tone: res.purchased ? 'emerald' : 'amber',
          text: res.purchased
            ? `${domain} is live`
            : `${domain} reserved — finish checkout to activate`,
          url: res.checkoutUrl,
        })
        setSearchResult(null)
        setInput('')
        setExpandedId(res.domain.status === 'active' ? null : res.domain._id)
        actionsProp.notify?.(
          res.purchased ? `${domain} connected` : `${domain} reserved`,
          res.purchased ? 'success' : 'neutral',
        )
      } else if (mcp && resolvedAppId) {
        await mcp.callTool('domains_buy', { appId: resolvedAppId, domain, maxPriceCents })
      }
    } catch (err) {
      setNotice({ tone: 'error', text: errorMessage(err) })
    } finally {
      setBusyKey(null)
    }
  }

  const handleConnect = async (rawDomain: string) => {
    const target = rawDomain.trim()
    if (!target || busyKey) return
    setBusyKey(`connect:${target}`)
    setNotice(null)
    try {
      if (actionsProp) {
        const created = await actionsProp.connect(target)
        setInput('')
        setSearchResult(null)
        setExpandedId(created.status === 'active' ? null : created._id)
        setNotice({
          tone: created.status === 'active' ? 'emerald' : 'amber',
          text:
            created.status === 'active'
              ? `${created.hostname} is live`
              : `${created.hostname} added — add DNS records below`,
        })
        actionsProp.notify?.(`Added ${created.hostname}`, 'success')
      } else if (mcp && resolvedAppId) {
        await mcp.callTool('domains_connect', { appId: resolvedAppId, domain: target })
        setInput('')
      }
    } catch (err) {
      setNotice({ tone: 'error', text: errorMessage(err) })
    } finally {
      setBusyKey(null)
    }
  }

  const handleSubmit = () => {
    if (!input.trim() || busyKey) return
    if (directConnectMode && typed.hostname) {
      void handleConnect(typed.hostname)
      return
    }
    void handleSearch()
  }

  const handleRefresh = async (domainId?: string, syncConvex = false) => {
    if (busyKey) return
    setBusyKey(domainId ? `refresh:${domainId}` : 'refresh:all')
    setNotice(null)
    try {
      if (actionsProp) {
        const res = await actionsProp.refresh(domainId, syncConvex)
        const activeCount = res.domains.filter((d) => d.status === 'active').length
        setNotice({
          tone: activeCount === res.domains.length ? 'emerald' : 'amber',
          text: `${activeCount} of ${res.domains.length} active`,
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
      setNotice({ tone: 'error', text: errorMessage(err) })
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
        actionsProp.notify?.('Primary domain updated', 'success')
      } else if (mcp && resolvedAppId) {
        await mcp.callTool('domains_setPrimary', { appId: resolvedAppId, domainId })
      }
    } catch (err) {
      setNotice({ tone: 'error', text: errorMessage(err) })
    } finally {
      setBusyKey(null)
    }
  }

  const handleRemove = async (domainId: string, hostname: string) => {
    if (busyKey) return
    setBusyKey(`remove:${domainId}`)
    setNotice(null)
    try {
      if (actionsProp) {
        await actionsProp.remove(domainId)
        actionsProp.notify?.(`Removed ${hostname}`, 'neutral')
      } else if (mcp && resolvedAppId) {
        await mcp.callTool('domains_remove', { appId: resolvedAppId, domainId })
      }
    } catch (err) {
      setNotice({ tone: 'error', text: errorMessage(err) })
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <div className={`ds-col ds-dom-root${compact ? ' is-compact' : ''}`}>
      {compact ? (
        <div className="ds-row-between" style={{ paddingBottom: 4 }}>
          <span style={{ fontSize: 15, fontWeight: 650, color: 'var(--ds-ink)' }}>
            {appName ? `${appName} · Domains` : 'Domains'}
          </span>
          {domains.length > 0 ? (
            <button
              type="button"
              className="ds-btn ds-ghost-icon ds-icon-30"
              aria-label="Refresh all domains"
              disabled={busyKey !== null}
              onClick={() => void handleRefresh()}
            >
              <Glyph name="refresh" size={14} />
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Single unified omnibox — Search to buy OR type any owned domain to connect */}
      <div className="ds-dom-bar">
        <Glyph name="search" size={15} color="var(--ds-ink-muted)" />
        <input
          type="text"
          className="ds-dom-input"
          aria-label="Search or enter a domain"
          placeholder={
            suggestedBase ? `${suggestedBase}.com or your domain` : 'Add or search a domain'
          }
          value={input}
          onChange={(e) => {
            setInput(e.target.value)
            if (!e.target.value.trim()) setSearchResult(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleSubmit()
          }}
        />
        {input || searchResult ? (
          <button
            type="button"
            className="ds-btn ds-ghost-icon"
            aria-label="Clear domain input"
            style={{ width: 26, height: 26, minWidth: 26, minHeight: 26 }}
            onClick={() => {
              setInput('')
              setSearchResult(null)
              setNotice(null)
            }}
          >
            <Glyph name="close" size={13.5} />
          </button>
        ) : null}
        <button
          type="button"
          className="ds-btn ds-dom-submit"
          aria-label={
            directConnectMode && typed.hostname
              ? `Connect ${typed.hostname}`
              : 'Check domain availability'
          }
          disabled={!input.trim() || busyKey !== null}
          onClick={handleSubmit}
        >
          {busyKey === 'search'
            ? 'Checking…'
            : directConnectMode
              ? busyKey === `connect:${typed.hostname}`
                ? 'Adding…'
                : 'Connect'
              : 'Search'}
        </button>
      </div>

      {/* Contextual single-line helper: instant connect for apex domains OR 1-click app-slug search */}
      {typed.hostname && !typed.isSubdomain && !alreadyConnectedTyped ? (
        <div className="ds-dom-inline-action">
          <div className="ds-row" style={{ gap: 8, minWidth: 0, flex: 1 }}>
            <Glyph name="plug" size={13.5} color="var(--ds-ink-secondary)" />
            <span className="ds-mono ds-truncate" style={{ fontSize: 13, fontWeight: 560 }}>
              {typed.hostname}
            </span>
          </div>
          <button
            type="button"
            className="ds-btn ds-dom-link-btn"
            aria-label={`Connect existing ${typed.hostname}`}
            disabled={busyKey !== null}
            onClick={() => void handleConnect(typed.hostname!)}
          >
            {busyKey === `connect:${typed.hostname}` ? 'Connecting…' : 'Connect for free'}
          </button>
        </div>
      ) : !searchResult && suggestedBase && !directConnectMode ? (
        <div className="ds-row-between" style={{ paddingInline: 2 }}>
          <button
            type="button"
            className="ds-btn ds-dom-hint-btn"
            disabled={busyKey !== null}
            onClick={() => void handleSearch(suggestedBase)}
          >
            <Glyph name="sparkle" size={12} color="var(--ds-ink-muted)" />
            <span>Search {suggestedBase} domains</span>
          </button>
          {rateLimit ? (
            <span className="ds-tabular" style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}>
              {rateLimit.remaining}/{rateLimit.limit} left
            </span>
          ) : null}
        </div>
      ) : null}

      {notice ? (
        <div role="status" className={`ds-dom-notice is-${notice.tone}`}>
          <span className={`ds-publish-dot is-${notice.tone}`} aria-hidden="true" />
          <span style={{ flex: 1, minWidth: 0 }}>{notice.text}</span>
          {notice.url ? (
            <button
              type="button"
              className="ds-btn ds-dom-link-btn"
              onClick={() => openUrl(notice.url!)}
            >
              Checkout
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Data-driven Search Results (clean hairline list, zero nested boxes) */}
      {searchResult ? (
        <section aria-label="Domain search results" className="ds-dom-section">
          <div className="ds-row-between" style={{ paddingBottom: 4 }}>
            <span className="ds-eyebrow">Available &amp; Taken</span>
            {rateLimit ? (
              <span className="ds-tabular" style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}>
                {rateLimit.remaining}/{rateLimit.limit} left
              </span>
            ) : null}
          </div>
          <div className="ds-dom-list">
            {searchResult.results.map((opt) => {
              const isConnected = connectedHostnames.has(opt.domain.toLowerCase())
              const isAvail = opt.available === 'available' || opt.available === 'premium'
              const isBuying = busyKey === `buy:${opt.domain}`
              const isConnecting = busyKey === `connect:${opt.domain}`
              return (
                <div key={opt.domain} className="ds-dom-row">
                  <div className="ds-row" style={{ gap: 9, minWidth: 0, flex: 1 }}>
                    <span
                      className={`ds-publish-dot is-${isConnected ? 'blue' : isAvail ? 'emerald' : 'neutral'}`}
                      aria-hidden="true"
                    />
                    <span
                      className="ds-mono ds-truncate"
                      style={{
                        fontSize: 13.5,
                        fontWeight: isAvail ? 600 : 480,
                        color: isAvail || isConnected ? 'var(--ds-ink)' : 'var(--ds-ink-muted)',
                      }}
                    >
                      {opt.domain}
                    </span>
                  </div>
                  <div className="ds-row" style={{ gap: 10, flexShrink: 0 }}>
                    {isConnected ? null : isAvail ? (
                      <span
                        className="ds-tabular"
                        style={{ fontSize: 12.5, color: 'var(--ds-ink-secondary)' }}
                      >
                        {formatDomainPrice(opt.priceCents)}/yr
                      </span>
                    ) : (
                      <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>Taken</span>
                    )}
                    {isConnected ? (
                      <span style={{ fontSize: 12, fontWeight: 580, color: 'var(--ds-emerald)' }}>
                        Connected
                      </span>
                    ) : isAvail ? (
                      <button
                        type="button"
                        className="ds-btn ds-dom-buy-btn"
                        aria-label={`Buy and connect ${opt.domain}`}
                        disabled={busyKey !== null}
                        onClick={() => void handleBuy(opt.domain, opt.priceCents)}
                      >
                        {isBuying ? 'Buying…' : 'Buy'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="ds-btn ds-dom-link-btn"
                        aria-label={`Connect ${opt.domain}`}
                        disabled={busyKey !== null}
                        onClick={() => void handleConnect(opt.domain)}
                      >
                        {isConnecting ? 'Adding…' : 'Connect'}
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      ) : null}

      {/* Connected Domains — calm, flat hairline rows with progressive DNS disclosure */}
      <section aria-label="Connected domains" className="ds-dom-section">
        {domains.length > 0 ? (
          <>
            <div className="ds-row-between" style={{ paddingBottom: 4 }}>
              <span className="ds-eyebrow">Connected · {domains.length}</span>
            </div>
            <div className="ds-dom-list">
              {domains.map((dom) => {
                const isPending = dom.status === 'pending_dns' || dom.status === 'error'
                const isOpen = expandedId === dom._id || isPending
                const isRefreshing = busyKey === `refresh:${dom._id}` || busyKey === 'refresh:all'
                return (
                  <div key={dom._id} className="ds-dom-item">
                    <div className="ds-dom-row">
                      <button
                        type="button"
                        className="ds-btn ds-dom-row-main"
                        aria-expanded={isOpen}
                        onClick={() => setExpandedId((cur) => (cur === dom._id ? null : dom._id))}
                      >
                        <span
                          className={`ds-publish-dot is-${dotTone(dom.status)}`}
                          aria-hidden="true"
                        />
                        <div className="ds-col" style={{ gap: 1, minWidth: 0, flex: 1 }}>
                          <span
                            className="ds-mono ds-truncate"
                            style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--ds-ink)' }}
                          >
                            {dom.hostname}
                          </span>
                          <span
                            className="ds-truncate"
                            style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}
                          >
                            {shortMeta(dom)}
                          </span>
                        </div>
                      </button>

                      <div className="ds-row" style={{ gap: 4, flexShrink: 0 }}>
                        {isPending ? (
                          <button
                            type="button"
                            className="ds-btn ds-dom-link-btn"
                            aria-label={`Refresh ${dom.hostname}`}
                            disabled={busyKey !== null}
                            onClick={() => void handleRefresh(dom._id, false)}
                          >
                            {isRefreshing ? 'Checking…' : 'Refresh'}
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="ds-btn ds-ghost-icon ds-icon-30"
                              aria-label={`Refresh ${dom.hostname}`}
                              disabled={busyKey !== null}
                              onClick={() => void handleRefresh(dom._id, false)}
                            >
                              <Glyph name="refresh" size={13.5} />
                            </button>
                            <button
                              type="button"
                              className="ds-btn ds-ghost-icon ds-icon-30"
                              aria-label={`Open ${dom.hostname}`}
                              onClick={() => openUrl(dom.url)}
                            >
                              <Glyph name="external" size={13.5} />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {isOpen ? (
                      <div className="ds-dom-drawer">
                        {dom.dnsRecords.length > 0 ? (
                          <div className="ds-dom-dns-table">
                            {dom.dnsRecords.map((rec, idx) => (
                              <div
                                key={`${rec.type}-${rec.name}-${idx}`}
                                className="ds-dom-dns-line"
                              >
                                <span className="ds-dom-dns-tag">{rec.type}</span>
                                <span
                                  className="ds-mono ds-truncate"
                                  style={{ fontSize: 12, color: 'var(--ds-ink)', maxWidth: 136 }}
                                >
                                  {rec.host}
                                </span>
                                <span
                                  className="ds-mono ds-truncate"
                                  style={{
                                    fontSize: 11.5,
                                    color: 'var(--ds-ink-secondary)',
                                    flex: 1,
                                    minWidth: 0,
                                  }}
                                >
                                  {rec.value}
                                </span>
                                <span
                                  className={`ds-publish-dot is-${rec.verified ? 'emerald' : 'amber'}`}
                                  aria-label={rec.verified ? 'Verified' : 'Pending'}
                                />
                                <button
                                  type="button"
                                  className="ds-btn ds-ghost-icon"
                                  aria-label={`Copy ${rec.type} value`}
                                  style={{ width: 26, height: 26, minWidth: 26, minHeight: 26 }}
                                  onClick={() => void copy(rec.value, `${rec.type} copied`)}
                                >
                                  <Glyph name="copy" size={12} />
                                </button>
                              </div>
                            ))}
                          </div>
                        ) : null}

                        <div className="ds-row-between" style={{ gap: 8, paddingTop: 2 }}>
                          <div className="ds-row" style={{ gap: 12, flexWrap: 'wrap' }}>
                            {!dom.isPrimary ? (
                              <button
                                type="button"
                                className="ds-btn ds-dom-text-action"
                                disabled={busyKey !== null}
                                onClick={() => void handleSetPrimary(dom._id)}
                              >
                                Set primary
                              </button>
                            ) : null}
                            {dom.routingMode === 'gateway' && payload?.convexConnected ? (
                              <button
                                type="button"
                                className="ds-btn ds-dom-text-action"
                                disabled={busyKey !== null}
                                onClick={() => void handleRefresh(dom._id, true)}
                              >
                                Sync to Convex
                              </button>
                            ) : null}
                            {dom.checkoutUrl ? (
                              <button
                                type="button"
                                className="ds-btn ds-dom-text-action"
                                onClick={() => openUrl(dom.checkoutUrl!)}
                              >
                                Finish checkout
                              </button>
                            ) : null}
                          </div>
                          <button
                            type="button"
                            className="ds-btn ds-dom-text-action is-danger"
                            aria-label={`Remove ${dom.hostname}`}
                            disabled={busyKey !== null}
                            onClick={() => void handleRemove(dom._id, dom.hostname)}
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          </>
        ) : null}

        {defaultUrl ? (
          <div className="ds-dom-default-line">
            <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>Default</span>
            <span
              className="ds-mono ds-truncate"
              style={{ fontSize: 12, color: 'var(--ds-ink-secondary)', flex: 1, minWidth: 0 }}
            >
              {defaultUrl.replace(/^https?:\/\//, '')}
            </span>
            <button
              type="button"
              className="ds-btn ds-ghost-icon"
              aria-label="Copy default address"
              style={{ width: 26, height: 26, minWidth: 26, minHeight: 26 }}
              onClick={() => void copy(defaultUrl, 'Address copied')}
            >
              <Glyph name="copy" size={12.5} />
            </button>
          </div>
        ) : null}
      </section>
    </div>
  )
}
