import { useMcpApp } from '@disposabl/kit/client/mcp'
import { useEffect, useMemo, useState } from 'react'
import {
  formatDomainPrice,
  type AppDomainItem,
  type AppDomainsListPayload,
  type DomainDnsRecord,
  type DomainSearchResponse,
} from '../../lib/domainsData'
import { Glyph } from '../design/Icons'

type DomainsViewActions = {
  search: (query: string) => Promise<DomainSearchResponse>
  link: (domain: string) => Promise<AppDomainItem>
  remove: (domainId: string, domain: string) => Promise<unknown>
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
    'provider' in v &&
    Array.isArray((v as { results?: unknown }).results)
  )
}

function isDomainItem(v: unknown): v is AppDomainItem {
  return typeof v === 'object' && v !== null && 'domain' in v && 'records' in v && 'status' in v
}

function isRemovePayload(v: unknown): v is { removed: boolean; domain?: string } {
  return (
    typeof v === 'object' &&
    v !== null &&
    'removed' in v &&
    typeof (v as { removed?: unknown }).removed === 'boolean'
  )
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
    | AppDomainItem
    | { removed: boolean; domain?: string }
  >()
  const [mcpList, setMcpList] = useState<AppDomainsListPayload | null>(null)
  const [searchResult, setSearchResult] = useState<DomainSearchResponse | null>(null)
  const [input, setInput] = useState('')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [liveRecordsByDomain, setLiveRecordsByDomain] = useState<Record<string, DomainDnsRecord[]>>(
    {},
  )
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [notice, setNotice] = useState<{
    tone: 'emerald' | 'amber' | 'error'
    text: string
  } | null>(null)

  useEffect(() => {
    if (!mcp?.data) return
    const d = mcp.data
    if (isListPayload(d)) {
      setMcpList(d)
    } else if (isSearchPayload(d)) {
      setSearchResult(d)
      setInput(d.query)
    } else if (isDomainItem(d)) {
      setMcpList((prev) =>
        prev
          ? { ...prev, domains: [d, ...prev.domains.filter((x) => x.domainId !== d.domainId)] }
          : {
              appId: d.appId,
              appSlug: '',
              defaultUrl: '',
              convexConnected: true,
              domains: [d],
            },
      )
      setLiveRecordsByDomain((prev) => {
        const key = d.domain.toLowerCase()
        if (d.status === 'verified') {
          if (!(key in prev)) return prev
          const next = { ...prev }
          delete next[key]
          return next
        }
        return { ...prev, [key]: d.records }
      })
      setSearchResult(null)
      setInput('')
      setExpandedId(d.status === 'verified' ? null : d.domainId)
      setNotice({
        tone: d.status === 'verified' ? 'emerald' : 'amber',
        text:
          d.status === 'verified'
            ? `${d.domain} is verified`
            : `${d.domain} is unverified — add DNS records below`,
      })
    } else if (isRemovePayload(d) && d.removed && d.domain) {
      const removedHost = d.domain.toLowerCase()
      setMcpList((prev) =>
        prev
          ? { ...prev, domains: prev.domains.filter((x) => x.domain.toLowerCase() !== removedHost) }
          : prev,
      )
      setLiveRecordsByDomain((prev) => {
        if (!(removedHost in prev)) return prev
        const next = { ...prev }
        delete next[removedHost]
        return next
      })
      setNotice({ tone: 'amber', text: `Removed ${d.domain}` })
    }
  }, [mcp?.data])

  useEffect(() => {
    if (mcp?.error) {
      setNotice({ tone: 'error', text: mcp.error })
    }
  }, [mcp?.error])

  const payload = mcp ? mcpList : isListPayload(dataProp) ? dataProp : null
  const compact = compactProp ?? Boolean(mcp)
  const domains = payload?.domains ?? []
  const linkedHostnames = useMemo(
    () => new Set(domains.map((d) => d.domain.toLowerCase())),
    [domains],
  )
  const resolvedAppId = payload?.appId
  const defaultUrl =
    payload?.defaultUrl ?? (appSlug ? `https://${appSlug}.disposabl.xyz` : undefined)
  const suggestedBase = (appSlug ?? payload?.appSlug ?? '').replace(/-/g, '')
  const typed = useMemo(() => parseTypedDomain(input), [input])
  const alreadyLinkedTyped = Boolean(typed.hostname && linkedHostnames.has(typed.hostname))
  const directLinkMode = Boolean(typed.hostname && typed.isSubdomain && !alreadyLinkedTyped)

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
        await mcp.callTool('v2_domains_search', { query: q })
      }
    } catch (err) {
      setNotice({ tone: 'error', text: errorMessage(err) })
    } finally {
      setBusyKey(null)
    }
  }

  const handleLink = async (rawDomain: string, isCheck = false) => {
    const target = rawDomain.trim()
    if (!target || busyKey) return
    setBusyKey(isCheck ? `check:${target}` : `link:${target}`)
    setNotice(null)
    try {
      if (actionsProp) {
        const result = await actionsProp.link(target)
        setLiveRecordsByDomain((prev) => {
          const key = result.domain.toLowerCase()
          if (result.status === 'verified') {
            if (!(key in prev)) return prev
            const next = { ...prev }
            delete next[key]
            return next
          }
          return { ...prev, [key]: result.records }
        })
        if (!isCheck) {
          setInput('')
          setSearchResult(null)
        }
        setExpandedId(result.status === 'verified' ? null : result.domainId)
        setNotice({
          tone: result.status === 'verified' ? 'emerald' : 'amber',
          text:
            result.status === 'verified'
              ? `${result.domain} is verified`
              : `${result.domain} is unverified — add DNS records below`,
        })
        actionsProp.notify?.(
          result.status === 'verified' ? `${result.domain} verified` : `Linked ${result.domain}`,
          result.status === 'verified' ? 'success' : 'neutral',
        )
      } else if (mcp && resolvedAppId) {
        await mcp.callTool('v2_domains_link', { appId: resolvedAppId, domain: target })
        if (!isCheck) setInput('')
      }
    } catch (err) {
      setNotice({ tone: 'error', text: errorMessage(err) })
    } finally {
      setBusyKey(null)
    }
  }

  const handleSubmit = () => {
    if (!input.trim() || busyKey) return
    if (directLinkMode && typed.hostname) {
      void handleLink(typed.hostname)
      return
    }
    void handleSearch()
  }

  const handleRemove = async (domainId: string, hostname: string) => {
    if (busyKey) return
    setBusyKey(`remove:${domainId}`)
    setNotice(null)
    try {
      if (actionsProp) {
        await actionsProp.remove(domainId, hostname)
        setLiveRecordsByDomain((prev) => {
          const key = hostname.toLowerCase()
          if (!(key in prev)) return prev
          const next = { ...prev }
          delete next[key]
          return next
        })
        actionsProp.notify?.(`Removed ${hostname}`, 'neutral')
      } else if (mcp && resolvedAppId) {
        await mcp.callTool('v2_domains_remove', { appId: resolvedAppId, domain: hostname })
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
        </div>
      ) : null}

      <div className="ds-dom-bar">
        <Glyph name="search" size={15} color="var(--ds-ink-muted)" />
        <input
          type="text"
          className="ds-dom-input"
          aria-label="Search or enter a domain"
          placeholder={
            suggestedBase ? `${suggestedBase}.com or your domain` : 'Search or link a domain'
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
            directLinkMode && typed.hostname
              ? `Link ${typed.hostname}`
              : 'Check domain availability'
          }
          disabled={!input.trim() || busyKey !== null}
          onClick={handleSubmit}
        >
          {busyKey === 'search'
            ? 'Checking…'
            : directLinkMode
              ? busyKey === `link:${typed.hostname}`
                ? 'Linking…'
                : 'Link'
              : 'Search'}
        </button>
      </div>

      {typed.hostname && !typed.isSubdomain && !alreadyLinkedTyped ? (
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
            aria-label={`Link ${typed.hostname}`}
            disabled={busyKey !== null}
            onClick={() => void handleLink(typed.hostname!)}
          >
            {busyKey === `link:${typed.hostname}` ? 'Linking…' : 'Link domain'}
          </button>
        </div>
      ) : !searchResult && suggestedBase && !directLinkMode ? (
        <div className="ds-row-between" style={{ paddingInline: 2 }}>
          <button
            type="button"
            className="ds-btn ds-dom-hint-btn"
            disabled={busyKey !== null}
            onClick={() => void handleSearch(suggestedBase)}
          >
            <Glyph name="search" size={12} color="var(--ds-ink-muted)" />
            <span>Search {suggestedBase} domains</span>
          </button>
        </div>
      ) : null}

      {notice ? (
        <div role="status" className={`ds-dom-notice is-${notice.tone}`}>
          <span className={`ds-publish-dot is-${notice.tone}`} aria-hidden="true" />
          <span style={{ flex: 1, minWidth: 0 }}>{notice.text}</span>
        </div>
      ) : null}

      {searchResult ? (
        <section aria-label="Domain search results" className="ds-dom-section">
          <div className="ds-row-between" style={{ paddingBottom: 4 }}>
            <span className="ds-eyebrow">Available &amp; Taken</span>
          </div>
          <div className="ds-dom-list">
            {searchResult.results.map((opt) => {
              const isLinked = linkedHostnames.has(opt.domain.toLowerCase())
              const isAvail = opt.available === 'available' || opt.available === 'premium'
              const isLinking = busyKey === `link:${opt.domain}`
              return (
                <div key={opt.domain} className="ds-dom-row">
                  <div className="ds-row" style={{ gap: 9, minWidth: 0, flex: 1 }}>
                    <span
                      className={`ds-publish-dot is-${isLinked ? 'blue' : isAvail ? 'emerald' : 'neutral'}`}
                      aria-hidden="true"
                    />
                    <span
                      className="ds-mono ds-truncate"
                      style={{
                        fontSize: 13.5,
                        fontWeight: isAvail ? 600 : 480,
                        color: isAvail || isLinked ? 'var(--ds-ink)' : 'var(--ds-ink-muted)',
                      }}
                    >
                      {opt.domain}
                    </span>
                  </div>
                  <div className="ds-row" style={{ gap: 10, flexShrink: 0 }}>
                    {isLinked ? null : isAvail ? (
                      <span
                        className="ds-tabular"
                        style={{ fontSize: 12.5, color: 'var(--ds-ink-secondary)' }}
                      >
                        {formatDomainPrice(opt.priceCents)}
                      </span>
                    ) : (
                      <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                        {opt.available === 'unknown' ? 'Unknown' : 'Taken'}
                      </span>
                    )}
                    {isLinked ? (
                      <span style={{ fontSize: 12, fontWeight: 580, color: 'var(--ds-emerald)' }}>
                        Linked
                      </span>
                    ) : isAvail ? (
                      <button
                        type="button"
                        className="ds-btn ds-dom-buy-btn"
                        aria-label={`Buy ${opt.domain} on Cloudflare`}
                        onClick={() => openUrl(opt.buyUrl)}
                      >
                        Buy on Cloudflare
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="ds-btn ds-dom-link-btn"
                        aria-label={`Link ${opt.domain}`}
                        disabled={busyKey !== null}
                        onClick={() => void handleLink(opt.domain)}
                      >
                        {isLinking ? 'Linking…' : 'Link'}
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      ) : null}

      <section aria-label="Linked domains" className="ds-dom-section">
        {domains.length > 0 ? (
          <>
            <div className="ds-row-between" style={{ paddingBottom: 4 }}>
              <span className="ds-eyebrow">Linked · {domains.length}</span>
            </div>
            <div className="ds-dom-list">
              {domains.map((dom) => {
                const isUnverified = dom.status === 'unverified'
                const isOpen = expandedId === dom.domainId || isUnverified
                const isChecking = busyKey === `check:${dom.domain}`
                const displayRecords = isUnverified
                  ? (liveRecordsByDomain[dom.domain.toLowerCase()] ?? dom.records)
                  : dom.records
                return (
                  <div key={dom.domainId} className="ds-dom-item">
                    <div className="ds-dom-row">
                      <button
                        type="button"
                        className="ds-btn ds-dom-row-main"
                        aria-expanded={isOpen}
                        onClick={() =>
                          setExpandedId((cur) => (cur === dom.domainId ? null : dom.domainId))
                        }
                      >
                        <span
                          className={`ds-publish-dot is-${isUnverified ? 'amber' : 'emerald'}`}
                          aria-hidden="true"
                        />
                        <div className="ds-col" style={{ gap: 1, minWidth: 0, flex: 1 }}>
                          <span
                            className="ds-mono ds-truncate"
                            style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--ds-ink)' }}
                          >
                            {dom.domain}
                          </span>
                          <span
                            className="ds-truncate"
                            style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}
                          >
                            {isUnverified ? 'Convex · Unverified' : 'Convex · Verified'}
                          </span>
                        </div>
                      </button>

                      <div className="ds-row" style={{ gap: 4, flexShrink: 0 }}>
                        {isUnverified ? (
                          <button
                            type="button"
                            className="ds-btn ds-dom-link-btn"
                            aria-label={`Verify ${dom.domain}`}
                            disabled={busyKey !== null}
                            onClick={() => void handleLink(dom.domain, true)}
                          >
                            {isChecking ? 'Checking…' : 'Check status'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="ds-btn ds-ghost-icon ds-icon-30"
                            aria-label={`Open ${dom.domain}`}
                            onClick={() => openUrl(dom.url)}
                          >
                            <Glyph name="external" size={13.5} />
                          </button>
                        )}
                      </div>
                    </div>

                    {isOpen ? (
                      <div className="ds-dom-drawer">
                        {displayRecords.length > 0 ? (
                          <div className="ds-dom-dns-table">
                            {displayRecords.map((rec, idx) => (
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
                                  aria-label={rec.verified ? 'Verified' : 'Unverified'}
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

                        {isUnverified ? (
                          <div className="ds-row-between" style={{ gap: 8, paddingTop: 2 }}>
                            <span style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}>
                              Add these records at your DNS provider, then check status.
                            </span>
                            <button
                              type="button"
                              className="ds-btn ds-dom-text-action is-danger"
                              aria-label={`Remove ${dom.domain}`}
                              disabled={busyKey !== null}
                              onClick={() => void handleRemove(dom.domainId, dom.domain)}
                            >
                              Remove
                            </button>
                          </div>
                        ) : null}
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
