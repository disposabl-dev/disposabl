import { useMcpApp } from '@disposabl/kit/client/mcp'
import { useEffect, useMemo, useState } from 'react'
import { cn } from '@disposabl/kit/client/ui/utils'
import {
  formatDomainPrice,
  type AppDomainItem,
  type AppDomainsListPayload,
  type DomainDnsRecord,
  type DomainSearchResponse,
} from '../../lib/domainsData'
import { settingsErrorMessage } from '../../lib/settingsData'
import { Glyph } from '../design/Icons'
import { ActionBtn, AlertBox, IconBtn, MetaStack, StatusDot } from '../shared/Primitives'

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
const SEARCH_BOX =
  'flex min-h-11 items-center gap-2 rounded-xl border border-border bg-muted py-1 ps-3 pe-1.5 focus-within:border-input focus-within:bg-card'
const SEARCH_INP =
  'min-w-0 flex-1 border-0 bg-transparent py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none'
const SUGGEST_BTN =
  'inline-flex min-h-11 cursor-pointer items-center gap-1.5 self-start border-0 bg-transparent px-0.5 text-xs font-medium text-muted-foreground hover:text-foreground disabled:opacity-45 sm:min-h-7'
const DOM_BTN =
  'flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left sm:min-h-9'
const RM_BTN =
  'min-h-11 cursor-pointer border-0 bg-transparent px-2 text-xs font-medium text-destructive hover:underline disabled:opacity-45 sm:min-h-7 sm:px-0'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const isList = (v: unknown): v is AppDomainsListPayload =>
  isObj(v) && 'appId' in v && Array.isArray(v.domains)

function parseDomain(raw: string) {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split(/[/?#:]/, 1)[0]
    ?.replace(/\.+$/, '')
  if (!s || !HOST_RE.test(s)) return { hostname: null, isSub: false }
  const labels = s.split('.')
  const tld = labels[labels.length - 1] ?? ''
  return tld.length < 2 || /^\d+$/.test(tld)
    ? { hostname: null, isSub: false }
    : { hostname: s, isSub: labels.length >= 3 }
}

const patchRecs = (
  prev: Record<string, DomainDnsRecord[]>,
  host: string,
  recs: DomainDnsRecord[] | null,
) => {
  const k = host.toLowerCase()
  if (recs) return { ...prev, [k]: recs }
  if (!(k in prev)) return prev
  const { [k]: _, ...rest } = prev
  return rest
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
    const ok = d.status === 'verified'
    setLiveRecs((prev) => patchRecs(prev, d.domain, ok ? null : d.records))
    if (clear) {
      setSearchRes(null)
      setInput('')
    }
    setExpandedId(ok ? null : d.domainId)
    setNotice({
      tone: ok ? 'emerald' : 'amber',
      text: ok ? `${d.domain} is verified` : `${d.domain} is unverified — add DNS records below`,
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
  const appId = payload?.appId
  const linked = useMemo(() => new Set(domains.map((d) => d.domain.toLowerCase())), [domains])
  const defaultUrl =
    payload?.defaultUrl ?? (p.appSlug ? `https://${p.appSlug}.disposabl.xyz` : undefined)
  const base = (p.appSlug ?? payload?.appSlug ?? '').replace(/-/g, '')
  const typed = useMemo(() => parseDomain(input), [input])
  const hasTyped = Boolean(typed.hostname && linked.has(typed.hostname))
  const directLink = Boolean(typed.hostname && typed.isSub && !hasTyped)
  const signInMsg = () => setNotice({ tone: 'amber', text: 'Sign in to manage custom domains.' })
  const copy = (text: string, lbl = 'Copied') =>
    void Promise.resolve(p.actions?.copyText?.(text)).then(() =>
      p.actions?.notify?.(lbl, 'success'),
    )
  const openUrl = (u: string) => (p.actions?.openUrl ? void p.actions.openUrl(u) : mcp?.openLink(u))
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
      else signInMsg()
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
      } else signInMsg()
    })
  }
  const remove = (id: string, host: string) =>
    run(`rm:${id}`, async () => {
      if (p.actions?.remove) {
        await p.actions.remove(id, host)
        setLiveRecs((prev) => patchRecs(prev, host, null))
        p.actions.notify?.(`Removed ${host}`, 'neutral')
      } else if (mcp && appId) await mcp.callTool('domains_remove', { appId, domain: host })
      else signInMsg()
    })
  const submit = () => {
    if (input.trim() && !busy) {
      if (directLink && typed.hostname) link(typed.hostname)
      else search()
    }
  }

  return (
    <div
      className={cn(
        'flex flex-col gap-3.5',
        compact && 'bg-background p-3.5 font-sans text-foreground',
      )}
    >
      {compact ? (
        <div className="pb-1 text-[15px] font-semibold text-foreground">
          {p.appName ? `${p.appName} · Domains` : 'Domains'}
        </div>
      ) : null}

      <div className={SEARCH_BOX}>
        <Glyph name="search" size={15} color="var(--muted-foreground)" />
        <input
          type="text"
          className={SEARCH_INP}
          aria-label="Search or enter a domain"
          placeholder={base ? `${base}.com or your domain` : 'Search or link a domain'}
          autoCapitalize="none"
          spellCheck={false}
          value={input}
          onChange={(e) => {
            setInput(e.target.value)
            if (!e.target.value.trim()) setSearchRes(null)
          }}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />
        {input || searchRes ? (
          <IconBtn
            icon="close"
            size={13.5}
            label="Clear domain input"
            className="sm:h-7 sm:w-7"
            onClick={() => {
              setInput('')
              setSearchRes(null)
              setNotice(null)
            }}
          />
        ) : null}
        <ActionBtn
          variant="default"
          className="min-h-11 px-3.5 text-xs sm:min-h-[34px]"
          aria-label={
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
        </ActionBtn>
      </div>

      {typed.hostname && !typed.isSub && !hasTyped ? (
        <div className="flex items-center justify-between gap-2.5 rounded-xl bg-muted px-3 py-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Glyph name="plug" size={13.5} color="var(--muted-foreground)" />
            <span className="truncate font-mono text-xs font-medium text-foreground">
              {typed.hostname}
            </span>
          </div>
          <ActionBtn
            variant="secondary"
            compact
            aria-label={`Link ${typed.hostname}`}
            disabled={busy !== null}
            onClick={() => link(typed.hostname!)}
          >
            {busy === `link:${typed.hostname}` ? 'Linking…' : 'Link domain'}
          </ActionBtn>
        </div>
      ) : !searchRes && base && !directLink ? (
        <button
          type="button"
          className={SUGGEST_BTN}
          disabled={busy !== null}
          onClick={() => search(base)}
        >
          <Glyph name="search" size={12} />
          Search {base} domains
        </button>
      ) : null}

      {notice ? (
        <AlertBox
          tone={notice.tone === 'error' ? 'error' : 'muted'}
          role="status"
          className="rounded-lg border-0 py-2"
        >
          <StatusDot tone={notice.tone} />
          <span className="min-w-0 flex-1">{notice.text}</span>
        </AlertBox>
      ) : null}

      {searchRes ? (
        <section aria-label="Domain search results" className="flex flex-col gap-1">
          <span className="pb-1 text-xs font-medium text-muted-foreground">
            Available &amp; Taken
          </span>
          <div className="flex flex-col divide-y divide-border">
            {searchRes.results.map((opt) => {
              const isLk = linked.has(opt.domain.toLowerCase())
              const isAv = opt.available === 'available' || opt.available === 'premium'
              return (
                <div
                  key={opt.domain}
                  className="flex min-h-12 items-center justify-between gap-2.5 px-0.5 py-1.5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <StatusDot tone={isLk ? 'blue' : isAv ? 'emerald' : 'neutral'} />
                    <span
                      className={cn(
                        'truncate font-mono text-sm',
                        isAv || isLk ? 'font-semibold text-foreground' : 'text-muted-foreground',
                      )}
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
                        <ActionBtn
                          variant="default"
                          compact
                          aria-label={`Buy ${opt.domain} on Cloudflare`}
                          onClick={() => openUrl(opt.buyUrl)}
                        >
                          Buy on Cloudflare
                        </ActionBtn>
                      </>
                    ) : (
                      <>
                        <span className="text-xs text-muted-foreground">
                          {opt.available === 'unknown' ? 'Unknown' : 'Taken'}
                        </span>
                        <ActionBtn
                          variant="secondary"
                          compact
                          aria-label={`Link ${opt.domain}`}
                          disabled={busy !== null}
                          onClick={() => link(opt.domain)}
                        >
                          {busy === `link:${opt.domain}` ? 'Linking…' : 'Link'}
                        </ActionBtn>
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
                const unv = dom.status === 'unverified'
                const open = expandedId === dom.domainId || unv
                const recs = unv ? (liveRecs[dom.domain.toLowerCase()] ?? dom.records) : dom.records
                return (
                  <div key={dom.domainId} className="flex flex-col">
                    <div className="flex min-h-12 items-center justify-between gap-2.5 px-0.5 py-1.5">
                      <button
                        type="button"
                        className={DOM_BTN}
                        aria-expanded={open}
                        onClick={() =>
                          setExpandedId((c) => (c === dom.domainId ? null : dom.domainId))
                        }
                      >
                        <StatusDot tone={unv ? 'amber' : 'emerald'} />
                        <MetaStack
                          title={dom.domain}
                          sub={unv ? 'Convex · Unverified' : 'Convex · Verified'}
                          mono
                          titleCls="font-semibold"
                          subCls="font-sans truncate"
                        />
                      </button>
                      {unv ? (
                        <ActionBtn
                          variant="secondary"
                          compact
                          aria-label={`Verify ${dom.domain}`}
                          disabled={busy !== null}
                          onClick={() => link(dom.domain, true)}
                        >
                          {busy === `check:${dom.domain}` ? 'Checking…' : 'Check status'}
                        </ActionBtn>
                      ) : (
                        <IconBtn
                          icon="external"
                          size={13.5}
                          label={`Open ${dom.domain}`}
                          onClick={() => openUrl(dom.url)}
                        />
                      )}
                    </div>
                    {open ? (
                      <div className="flex flex-col gap-2 ps-4 pb-3">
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
                                <StatusDot
                                  tone={r.verified ? 'emerald' : 'amber'}
                                  label={r.verified ? 'Verified' : 'Unverified'}
                                />
                                <IconBtn
                                  icon="copy"
                                  size={12}
                                  label={`Copy ${r.type} value`}
                                  className="sm:h-7 sm:w-7"
                                  onClick={() => copy(r.value, `${r.type} copied`)}
                                />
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
                              className={RM_BTN}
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
            <IconBtn
              icon="copy"
              size={12.5}
              label="Copy default address"
              className="sm:h-7 sm:w-7"
              onClick={() => copy(defaultUrl, 'Address copied')}
            />
          </div>
        ) : null}
      </section>
    </div>
  )
}
