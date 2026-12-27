import { useMcpApp } from '@disposabl/kit/client/mcp'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  formatDomainPrice,
  type AppDomainItem,
  type AppDomainsListPayload,
  type DomainDnsRecord,
  type DomainSearchResponse,
} from '../../lib/domainsData'
import { settingsErrorMessage } from '../../lib/settingsData'
import { cn } from '@disposabl/kit/client/ui/utils'
import { Glyph } from '../design/Icons'

type Actions = {
  search?: (q: string) => Promise<DomainSearchResponse>
  link?: (d: string) => Promise<AppDomainItem>
  remove?: (id: string, d: string) => Promise<unknown>
  copyText?: (t: string) => Promise<void> | void
  openUrl?: (u: string) => Promise<void> | void
  notify?: (m: string, tone?: 'success' | 'neutral' | 'error') => void
}
type McpData =
  | AppDomainsListPayload
  | DomainSearchResponse
  | AppDomainItem
  | { removed: boolean; domain?: string }
const HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/
const DOT = {
  emerald: 'bg-success',
  amber: 'bg-warning',
  blue: 'bg-info',
  error: 'bg-destructive',
  neutral: 'bg-muted-foreground',
} as const
const BTN = {
  p: 'inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border-0 bg-primary px-3 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:cursor-default disabled:opacity-45 sm:min-h-8',
  s: 'inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border-0 bg-muted px-2.5 text-xs font-medium text-foreground hover:bg-accent disabled:cursor-default disabled:opacity-45 sm:min-h-8',
  i: 'inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-45 sm:h-7 sm:w-7',
} as const

const Dot = (p: { tone: keyof typeof DOT; label?: string }) => (
  <span
    className={`h-2 w-2 shrink-0 rounded-full ${DOT[p.tone]}`}
    aria-label={p.label}
    aria-hidden={!p.label || undefined}
  />
)
const DomBtn = (p: {
  k: keyof typeof BTN
  label?: string
  disabled?: boolean
  cls?: string
  onClick: () => void
  children: ReactNode
}) => (
  <button
    type="button"
    className={cn(BTN[p.k], p.cls)}
    aria-label={p.label}
    disabled={p.disabled}
    onClick={p.onClick}
  >
    {p.children}
  </button>
)
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const isList = (v: unknown): v is AppDomainsListPayload =>
  isObj(v) && 'appId' in v && Array.isArray(v.domains)

function parseDomain(raw: string) {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split(/[/?#]/, 1)[0]
    ?.split(':', 1)[0]
    ?.replace(/\.+$/, '')
  if (!s || !HOST_RE.test(s)) return { hostname: null, isSub: false }
  const labels = s.split('.'),
    tld = labels[labels.length - 1] ?? ''
  return tld.length < 2 || /^\d+$/.test(tld)
    ? { hostname: null, isSub: false }
    : { hostname: s, isSub: labels.length >= 3 }
}

function patchRecs(
  prev: Record<string, DomainDnsRecord[]>,
  host: string,
  recs: DomainDnsRecord[] | null,
) {
  const k = host.toLowerCase()
  if (!recs) {
    if (!(k in prev)) return prev
    const next = { ...prev }
    delete next[k]
    return next
  }
  return { ...prev, [k]: recs }
}

export type DomainsViewProps = {
  appName?: string
  appSlug?: string
  data?: AppDomainsListPayload | null
  compact?: boolean
  actions?: Actions
}

export function DomainsView(p: DomainsViewProps) {
  const mcp = useMcpApp<McpData>()
  const [mcpList, setMcpList] = useState<AppDomainsListPayload | null>(null)
  const [searchRes, setSearchRes] = useState<DomainSearchResponse | null>(null)
  const [input, setInput] = useState('')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [liveRecs, setLiveRecs] = useState<Record<string, DomainDnsRecord[]>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<{
    tone: 'emerald' | 'amber' | 'error'
    text: string
  } | null>(null)

  const applyDomain = (d: AppDomainItem, clear: boolean) => {
    setLiveRecs((prev) => patchRecs(prev, d.domain, d.status === 'verified' ? null : d.records))
    if (clear) {
      setSearchRes(null)
      setInput('')
    }
    setExpandedId(d.status === 'verified' ? null : d.domainId)
    setNotice({
      tone: d.status === 'verified' ? 'emerald' : 'amber',
      text:
        d.status === 'verified'
          ? `${d.domain} is verified`
          : `${d.domain} is unverified — add DNS records below`,
    })
  }

  useEffect(() => {
    const d = mcp?.data
    if (!isObj(d)) return
    if (isList(d)) setMcpList(d)
    else if ('provider' in d && Array.isArray(d.results)) {
      setSearchRes(d as DomainSearchResponse)
      setInput((d as DomainSearchResponse).query)
    } else if ('domain' in d && 'records' in d && 'status' in d) {
      const it = d as AppDomainItem
      setMcpList((prev) =>
        prev
          ? { ...prev, domains: [it, ...prev.domains.filter((x) => x.domainId !== it.domainId)] }
          : { appId: it.appId, appSlug: '', defaultUrl: '', convexConnected: true, domains: [it] },
      )
      applyDomain(it, true)
    } else if ('removed' in d && d.removed === true && typeof d.domain === 'string') {
      const h = d.domain.toLowerCase()
      setMcpList((prev) =>
        prev
          ? { ...prev, domains: prev.domains.filter((x) => x.domain.toLowerCase() !== h) }
          : prev,
      )
      setLiveRecs((prev) => patchRecs(prev, h, null))
      setNotice({ tone: 'amber', text: `Removed ${d.domain}` })
    }
  }, [mcp?.data])

  useEffect(() => {
    if (mcp?.error) setNotice({ tone: 'error', text: mcp.error })
  }, [mcp?.error])

  const payload = mcp ? mcpList : isList(p.data) ? p.data : null
  const compact = p.compact ?? Boolean(mcp)
  const domains = payload?.domains ?? []
  const linked = useMemo(() => new Set(domains.map((d) => d.domain.toLowerCase())), [domains])
  const appId = payload?.appId
  const defaultUrl =
    payload?.defaultUrl ?? (p.appSlug ? `https://${p.appSlug}.disposabl.xyz` : undefined)
  const base = (p.appSlug ?? payload?.appSlug ?? '').replace(/-/g, '')
  const typed = useMemo(() => parseDomain(input), [input])
  const hasTyped = Boolean(typed.hostname && linked.has(typed.hostname))
  const directLink = Boolean(typed.hostname && typed.isSub && !hasTyped)

  const copy = (text: string, lbl = 'Copied') =>
    void Promise.resolve(p.actions?.copyText?.(text)).then(() =>
      p.actions?.notify?.(lbl, 'success'),
    )
  const openUrl = (u: string) => {
    if (p.actions?.openUrl) void p.actions.openUrl(u)
    else mcp?.openLink(u)
  }
  const run = (key: string, fn: () => Promise<void>) => {
    if (busy) return
    setBusy(key)
    setNotice(null)
    void fn()
      .catch((e) =>
        setNotice({ tone: 'error', text: settingsErrorMessage(e, 'Could not complete request.') }),
      )
      .finally(() => setBusy(null))
  }

  const search = (override?: string) => {
    const q = (override ?? input).trim()
    if (!q) return
    if (override !== undefined) setInput(override)
    run('search', async () => {
      if (p.actions?.search) setSearchRes(await p.actions.search(q))
      else if (mcp) await mcp.callTool('domains_search', { query: q })
      else setNotice({ tone: 'amber', text: 'Sign in to manage custom domains.' })
    })
  }

  const link = (raw: string, check = false) => {
    const t = raw.trim()
    if (!t) return
    run(check ? `check:${t}` : `link:${t}`, async () => {
      if (p.actions?.link) {
        const res = await p.actions.link(t)
        applyDomain(res, !check)
        p.actions.notify?.(
          res.status === 'verified' ? `${res.domain} verified` : `Linked ${res.domain}`,
          res.status === 'verified' ? 'success' : 'neutral',
        )
      } else if (mcp && appId) {
        await mcp.callTool('domains_link', { appId, domain: t })
        if (!check) setInput('')
      } else setNotice({ tone: 'amber', text: 'Sign in to manage custom domains.' })
    })
  }

  const remove = (id: string, host: string) =>
    run(`rm:${id}`, async () => {
      if (p.actions?.remove) {
        await p.actions.remove(id, host)
        setLiveRecs((prev) => patchRecs(prev, host, null))
        p.actions.notify?.(`Removed ${host}`, 'neutral')
      } else if (mcp && appId) await mcp.callTool('domains_remove', { appId, domain: host })
      else setNotice({ tone: 'amber', text: 'Sign in to manage custom domains.' })
    })

  const submit = () => {
    if (input.trim() && !busy) {
      if (directLink && typed.hostname) link(typed.hostname)
      else search()
    }
  }

  return (
    <div
      className={`flex flex-col gap-3.5 ${compact ? 'bg-background p-3.5 font-sans text-foreground' : ''}`}
    >
      {compact ? (
        <div className="pb-1 text-[15px] font-semibold text-foreground">
          {p.appName ? `${p.appName} · Domains` : 'Domains'}
        </div>
      ) : null}

      <div className="flex min-h-11 items-center gap-2 rounded-xl border border-border bg-muted py-1 ps-3 pe-1.5 focus-within:border-input focus-within:bg-card">
        <Glyph name="search" size={15} color="var(--muted-foreground)" />
        <input
          type="text"
          className="min-w-0 flex-1 border-0 bg-transparent py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
          aria-label="Search or enter a domain"
          placeholder={base ? `${base}.com or your domain` : 'Search or link a domain'}
          value={input}
          onChange={(e) => {
            setInput(e.target.value)
            if (!e.target.value.trim()) setSearchRes(null)
          }}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />
        {input || searchRes ? (
          <DomBtn
            k="i"
            label="Clear domain input"
            onClick={() => {
              setInput('')
              setSearchRes(null)
              setNotice(null)
            }}
          >
            <Glyph name="close" size={13.5} />
          </DomBtn>
        ) : null}
        <DomBtn
          k="p"
          cls="min-h-11 px-3.5 sm:min-h-[34px]"
          label={
            directLink && typed.hostname ? `Link ${typed.hostname}` : 'Check domain availability'
          }
          disabled={!input.trim() || busy !== null}
          onClick={submit}
        >
          {busy === 'search'
            ? 'Checking…'
            : directLink
              ? busy === `link:${typed.hostname}`
                ? 'Linking…'
                : 'Link'
              : 'Search'}
        </DomBtn>
      </div>

      {typed.hostname && !typed.isSub && !hasTyped ? (
        <div className="flex items-center justify-between gap-2.5 rounded-xl bg-muted px-3 py-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Glyph name="plug" size={13.5} color="var(--muted-foreground)" />
            <span className="truncate font-mono text-xs font-medium text-foreground">
              {typed.hostname}
            </span>
          </div>
          <DomBtn
            k="s"
            label={`Link ${typed.hostname}`}
            disabled={busy !== null}
            onClick={() => link(typed.hostname!)}
          >
            {busy === `link:${typed.hostname}` ? 'Linking…' : 'Link domain'}
          </DomBtn>
        </div>
      ) : !searchRes && base && !directLink ? (
        <button
          type="button"
          className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 self-start border-0 bg-transparent px-0.5 text-xs font-medium text-muted-foreground hover:text-foreground disabled:opacity-45 sm:min-h-7"
          disabled={busy !== null}
          onClick={() => search(base)}
        >
          <Glyph name="search" size={12} />
          Search {base} domains
        </button>
      ) : null}

      {notice ? (
        <div
          role="status"
          className={`flex items-center gap-2 rounded-lg px-3 py-2 text-xs ${notice.tone === 'error' ? 'bg-destructive/10 text-destructive' : 'bg-muted text-foreground'}`}
        >
          <Dot tone={notice.tone} />
          <span className="min-w-0 flex-1">{notice.text}</span>
        </div>
      ) : null}

      {searchRes ? (
        <section aria-label="Domain search results" className="flex flex-col gap-1">
          <span className="pb-1 text-xs font-medium text-muted-foreground">
            Available &amp; Taken
          </span>
          <div className="flex flex-col divide-y divide-border">
            {searchRes.results.map((opt) => {
              const isLk = linked.has(opt.domain.toLowerCase()),
                isAv = opt.available === 'available' || opt.available === 'premium'
              return (
                <div
                  key={opt.domain}
                  className="flex min-h-12 items-center justify-between gap-2.5 px-0.5 py-1.5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <Dot tone={isLk ? 'blue' : isAv ? 'emerald' : 'neutral'} />
                    <span
                      className={`truncate font-mono text-sm ${isAv || isLk ? 'font-semibold text-foreground' : 'text-muted-foreground'}`}
                    >
                      {opt.domain}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2.5">
                    {isLk ? (
                      <span className="text-xs font-semibold text-success">Linked</span>
                    ) : isAv ? (
                      <>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {formatDomainPrice(opt.priceCents)}
                        </span>
                        <DomBtn
                          k="p"
                          label={`Buy ${opt.domain} on Cloudflare`}
                          onClick={() => openUrl(opt.buyUrl)}
                        >
                          Buy on Cloudflare
                        </DomBtn>
                      </>
                    ) : (
                      <>
                        <span className="text-xs text-muted-foreground">
                          {opt.available === 'unknown' ? 'Unknown' : 'Taken'}
                        </span>
                        <DomBtn
                          k="s"
                          label={`Link ${opt.domain}`}
                          disabled={busy !== null}
                          onClick={() => link(opt.domain)}
                        >
                          {busy === `link:${opt.domain}` ? 'Linking…' : 'Link'}
                        </DomBtn>
                      </>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      ) : null}

      <section aria-label="Linked domains" className="flex flex-col gap-1">
        {domains.length > 0 ? (
          <>
            <span className="pb-1 text-xs font-medium text-muted-foreground">
              Linked · {domains.length}
            </span>
            <div className="flex flex-col divide-y divide-border">
              {domains.map((dom) => {
                const unv = dom.status === 'unverified',
                  open = expandedId === dom.domainId || unv
                const recs = unv ? (liveRecs[dom.domain.toLowerCase()] ?? dom.records) : dom.records
                return (
                  <div key={dom.domainId} className="flex flex-col">
                    <div className="flex min-h-12 items-center justify-between gap-2.5 px-0.5 py-1.5">
                      <button
                        type="button"
                        className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left sm:min-h-9"
                        aria-expanded={open}
                        onClick={() =>
                          setExpandedId((c) => (c === dom.domainId ? null : dom.domainId))
                        }
                      >
                        <Dot tone={unv ? 'amber' : 'emerald'} />
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="truncate font-mono text-sm font-semibold text-foreground">
                            {dom.domain}
                          </span>
                          <span className="truncate text-xs text-muted-foreground">
                            {unv ? 'Convex · Unverified' : 'Convex · Verified'}
                          </span>
                        </div>
                      </button>
                      {unv ? (
                        <DomBtn
                          k="s"
                          label={`Verify ${dom.domain}`}
                          disabled={busy !== null}
                          onClick={() => link(dom.domain, true)}
                        >
                          {busy === `check:${dom.domain}` ? 'Checking…' : 'Check status'}
                        </DomBtn>
                      ) : (
                        <DomBtn
                          k="i"
                          cls="sm:h-8 sm:w-8"
                          label={`Open ${dom.domain}`}
                          onClick={() => openUrl(dom.url)}
                        >
                          <Glyph name="external" size={13.5} />
                        </DomBtn>
                      )}
                    </div>
                    {open ? (
                      <div className="flex flex-col gap-2 pb-3 ps-4">
                        {recs.length > 0 ? (
                          <div className="flex flex-col divide-y divide-border rounded-xl bg-muted px-2.5 py-0.5">
                            {recs.map((r, i) => (
                              <div
                                key={`${r.type}-${r.name}-${i}`}
                                className="flex min-h-9 items-center gap-2"
                              >
                                <span className="w-10 shrink-0 font-mono text-[11px] font-semibold text-muted-foreground">
                                  {r.type}
                                </span>
                                <span className="max-w-34 truncate font-mono text-xs text-foreground">
                                  {r.host}
                                </span>
                                <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
                                  {r.value}
                                </span>
                                <Dot
                                  tone={r.verified ? 'emerald' : 'amber'}
                                  label={r.verified ? 'Verified' : 'Unverified'}
                                />
                                <DomBtn
                                  k="i"
                                  label={`Copy ${r.type} value`}
                                  onClick={() => copy(r.value, `${r.type} copied`)}
                                >
                                  <Glyph name="copy" size={12} />
                                </DomBtn>
                              </div>
                            ))}
                          </div>
                        ) : null}
                        {unv ? (
                          <div className="flex items-center justify-between gap-2 pt-0.5">
                            <span className="text-xs text-muted-foreground">
                              Add these records at your DNS provider, then check status.
                            </span>
                            <button
                              type="button"
                              className="min-h-11 cursor-pointer border-0 bg-transparent px-2 text-xs font-medium text-destructive hover:underline disabled:opacity-45 sm:min-h-7 sm:px-0"
                              aria-label={`Remove ${dom.domain}`}
                              disabled={busy !== null}
                              onClick={() => remove(dom.domainId, dom.domain)}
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
          <div className="mt-0.5 flex items-center gap-2.5 border-t border-border px-0.5 pt-2.5">
            <span className="text-xs text-muted-foreground">Default</span>
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
              {defaultUrl.replace(/^https?:\/\//, '')}
            </span>
            <DomBtn
              k="i"
              label="Copy default address"
              onClick={() => copy(defaultUrl, 'Address copied')}
            >
              <Glyph name="copy" size={12.5} />
            </DomBtn>
          </div>
        ) : null}
      </section>
    </div>
  )
}
