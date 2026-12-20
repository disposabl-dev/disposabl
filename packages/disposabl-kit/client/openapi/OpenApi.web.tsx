import './OpenApi.web.css'
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { project } from '../../features'
import { AppLogo } from '../AppLogo'
import {
  buildCurlSnippet,
  buildExampleInput,
  buildExampleValue,
  buildFetchSnippet,
  buildPythonSnippet,
  formatEndpointMarkdown,
  formatOpenApiMarkdown,
  formatQueryUrl,
  formatSchemaType,
} from './helpers'
import type { OpenApiDocument, OpenApiEndpointItem, OpenApiJsonSchema } from './types'

const SESSION_KEY_STORAGE = 'disposabl_openapi_bearer'

function SchemaTree({ schema, depth = 0 }: { schema?: OpenApiJsonSchema; depth?: number }) {
  if (!schema) {
    return <div className="oa-schema-primitive">any</div>
  }
  if (schema.type === 'object' && schema.properties && Object.keys(schema.properties).length > 0) {
    const required = new Set(schema.required ?? [])
    return (
      <div>
        {Object.entries(schema.properties).map(([name, prop]) => (
          <div key={name} className="oa-schema-row">
            <div className="oa-schema-row-head">
              <span className="oa-field-name">{name}</span>
              <span className="oa-field-type">{formatSchemaType(prop)}</span>
              {required.has(name) ? <span className="oa-field-req">required</span> : null}
            </div>
            {prop.description ? <p className="oa-field-desc">{prop.description}</p> : null}
            {depth < 2 && prop.type === 'object' && prop.properties && Object.keys(prop.properties).length > 0 ? (
              <div className="oa-schema-nested">
                <SchemaTree schema={prop} depth={depth + 1} />
              </div>
            ) : null}
            {depth < 2 &&
            prop.type === 'array' &&
            prop.items?.type === 'object' &&
            prop.items.properties &&
            Object.keys(prop.items.properties).length > 0 ? (
              <div className="oa-schema-nested">
                <SchemaTree schema={prop.items} depth={depth + 1} />
              </div>
            ) : null}
          </div>
        ))}
      </div>
    )
  }
  return <div className="oa-schema-primitive">{formatSchemaType(schema)}</div>
}

function EndpointPanel({
  endpoint,
  origin,
  apiKey,
}: {
  endpoint: OpenApiEndpointItem
  origin: string
  apiKey: string
}) {
  const [tab, setTab] = useState<'curl' | 'ts' | 'python' | 'try'>('curl')
  const [copied, setCopied] = useState(false)
  const defaultInput = useMemo(() => JSON.stringify(buildExampleInput(endpoint), null, 2), [endpoint])
  const [payloadText, setPayloadText] = useState(defaultInput)
  const [sending, setSending] = useState(false)
  const [result, setResult] = useState<{ status: number; durationMs: number; body: string } | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1600)
    return () => window.clearTimeout(timer)
  }, [copied])

  const snippet = useMemo(() => {
    if (tab === 'ts') return buildFetchSnippet(endpoint, origin)
    if (tab === 'python') return buildPythonSnippet(endpoint, origin)
    return buildCurlSnippet(endpoint, origin)
  }, [tab, endpoint, origin])

  const copySnippet = async () => {
    try {
      await navigator.clipboard.writeText(snippet)
      setCopied(true)
    } catch {
      // Clipboard may be unavailable.
    }
  }

  const runRequest = async () => {
    setErrorMsg(null)
    setSending(true)
    const started = performance.now()
    try {
      let parsed: Record<string, unknown> = {}
      const trimmed = payloadText.trim()
      if (trimmed) {
        const raw = JSON.parse(trimmed) as unknown
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new Error('Arguments must be a JSON object.')
        }
        parsed = raw as Record<string, unknown>
      }
      const headers: Record<string, string> = {}
      if (apiKey.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`
      let url = endpoint.path
      const init: RequestInit = { method: endpoint.method, headers }
      if (endpoint.method === 'GET') {
        url = formatQueryUrl(endpoint.path, parsed, '')
      } else {
        headers['Content-Type'] = 'application/json'
        init.body = JSON.stringify(parsed)
      }
      const response = await fetch(url, init)
      const text = await response.text()
      let pretty = text
      try {
        pretty = JSON.stringify(JSON.parse(text), null, 2)
      } catch {
        // Keep raw text if not JSON.
      }
      setResult({
        status: response.status,
        durationMs: Math.round(performance.now() - started),
        body: pretty || '(empty response)',
      })
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Request failed')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="oa-panel">
      <div className="oa-panel-tabs">
        <div className="oa-tab-group" role="tablist" aria-label={`Examples for ${endpoint.path}`}>
          {(
            [
              ['curl', 'cURL'],
              ['ts', 'TypeScript'],
              ['python', 'Python'],
              ['try', 'Try it'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`oa-tab${tab === id ? ' oa-tab-active' : ''}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
        {tab !== 'try' ? (
          <button type="button" className="oa-btn" onClick={() => void copySnippet()}>
            {copied ? 'Copied' : 'Copy'}
          </button>
        ) : null}
      </div>

      {tab !== 'try' ? (
        <pre className="oa-code-pre">
          <code>{snippet}</code>
        </pre>
      ) : (
        <div className="oa-try-body">
          <label className="oa-try-label" htmlFor={`try-${endpoint.id}`}>
            {endpoint.method === 'GET' ? 'Query arguments (JSON)' : 'Request body (JSON)'}
          </label>
          <textarea
            id={`try-${endpoint.id}`}
            className="oa-try-textarea"
            value={payloadText}
            onChange={(e) => setPayloadText(e.target.value)}
            spellCheck={false}
          />
          <div className="oa-try-actions">
            <span className="oa-meta-label">
              {apiKey.trim() ? 'Bearer key set' : 'Set Bearer key above to authenticate'}
            </span>
            <button
              type="button"
              className="oa-btn oa-btn-primary"
              disabled={sending}
              onClick={() => void runRequest()}
            >
              {sending ? 'Sending…' : `Send ${endpoint.method}`}
            </button>
          </div>
          {errorMsg ? <div className="oa-try-status oa-status-err">{errorMsg}</div> : null}
          {result ? (
            <div className="oa-try-result">
              <div className="oa-try-status">
                <span className={result.status >= 200 && result.status < 300 ? 'oa-status-ok' : 'oa-status-err'}>
                  HTTP {result.status}
                </span>
                <span className="oa-meta-label">{result.durationMs} ms</span>
              </div>
              <pre className="oa-code-pre">
                <code>{result.body}</code>
              </pre>
            </div>
          ) : null}
        </div>
      )}
    </div>
  )
}

function EndpointSection({
  endpoint,
  origin,
  apiKey,
}: {
  endpoint: OpenApiEndpointItem
  origin: string
  apiKey: string
}) {
  const [copiedMd, setCopiedMd] = useState(false)
  const exampleResponse = useMemo(() => {
    if (!endpoint.responseSchema) return null
    return JSON.stringify(buildExampleValue(endpoint.responseSchema, 0), null, 2)
  }, [endpoint.responseSchema])

  useEffect(() => {
    if (!copiedMd) return
    const timer = window.setTimeout(() => setCopiedMd(false), 1600)
    return () => window.clearTimeout(timer)
  }, [copiedMd])

  const copyForLlm = async () => {
    try {
      await navigator.clipboard.writeText(formatEndpointMarkdown(endpoint, origin))
      setCopiedMd(true)
    } catch {
      // Clipboard may be unavailable.
    }
  }

  return (
    <article id={endpoint.id} className="oa-endpoint" data-testid={`openapi-endpoint-${endpoint.operationId}`}>
      <div className="oa-endpoint-spec">
        <div className="oa-endpoint-head">
          <div className="oa-endpoint-route">
            <span className={`oa-method oa-method-lg oa-method-${endpoint.method.toLowerCase()}`}>
              {endpoint.method}
            </span>
            <a href={`#${endpoint.id}`} className="oa-endpoint-path">
              {endpoint.path}
            </a>
          </div>
          {endpoint.description ? <p className="oa-endpoint-desc">{endpoint.description}</p> : null}
          <div className="oa-endpoint-badges">
            <span className="oa-chip">scope: {endpoint.scope}</span>
            {endpoint.kind ? <span className="oa-chip">{endpoint.kind}</span> : null}
            {endpoint.destructive ? <span className="oa-chip oa-chip-danger">destructive</span> : null}
            <button type="button" className="oa-btn" onClick={() => void copyForLlm()}>
              {copiedMd ? 'Copied Markdown' : 'Copy for LLM'}
            </button>
          </div>
        </div>

        {endpoint.parameters.length > 0 ? (
          <div>
            <h3 className="oa-subhead">Query Parameters</h3>
            <div className="oa-schema-box">
              {endpoint.parameters.map((param) => (
                <div key={param.name} className="oa-schema-row">
                  <div className="oa-schema-row-head">
                    <span className="oa-field-name">{param.name}</span>
                    <span className="oa-field-type">{formatSchemaType(param.schema)}</span>
                    {param.required ? <span className="oa-field-req">required</span> : null}
                  </div>
                  {param.description ? <p className="oa-field-desc">{param.description}</p> : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {endpoint.requestSchema?.properties && Object.keys(endpoint.requestSchema.properties).length > 0 ? (
          <div>
            <h3 className="oa-subhead">Request Body (application/json)</h3>
            <div className="oa-schema-box">
              <SchemaTree schema={endpoint.requestSchema} />
            </div>
          </div>
        ) : null}

        {endpoint.responseSchema ? (
          <div>
            <h3 className="oa-subhead">Response · 200 OK</h3>
            <div className="oa-schema-box">
              <SchemaTree schema={endpoint.responseSchema} />
            </div>
            {exampleResponse ? (
              <details style={{ marginTop: 8 }}>
                <summary className="oa-subhead" style={{ cursor: 'pointer', marginBottom: 0 }}>
                  Example response JSON
                </summary>
                <div className="oa-schema-box" style={{ marginTop: 8 }}>
                  <pre className="oa-code-pre">
                    <code>{exampleResponse}</code>
                  </pre>
                </div>
              </details>
            ) : null}
          </div>
        ) : null}
      </div>

      <EndpointPanel endpoint={endpoint} origin={origin} apiKey={apiKey} />
    </article>
  )
}

export interface OpenApiPageProps {
  document: OpenApiDocument
  hasDocs?: boolean
}

export function OpenApiPage({ document: doc, hasDocs = false }: OpenApiPageProps) {
  const [query, setQuery] = useState('')
  const [methodFilter, setMethodFilter] = useState<string>('')
  const [apiKey, setApiKey] = useState('')
  const [origin, setOrigin] = useState(doc.serverUrl || 'https://your-app.convex.site')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [activeId, setActiveId] = useState(doc.groups[0]?.endpoints[0]?.id ?? '')
  const [copiedAll, setCopiedAll] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)

  const deferredQuery = useDeferredValue(query)

  useEffect(() => {
    if (typeof window === 'undefined') return
    if (!doc.serverUrl && window.location.origin && window.location.origin !== 'null') {
      setOrigin(window.location.origin)
    }
    try {
      const saved = window.sessionStorage.getItem(SESSION_KEY_STORAGE)
      if (saved) setApiKey(saved)
    } catch {
      // Ignore storage restrictions.
    }
  }, [doc.serverUrl])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        searchRef.current?.focus()
      } else if (event.key === 'Escape') {
        setDrawerOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (!copiedAll) return
    const timer = window.setTimeout(() => setCopiedAll(false), 1800)
    return () => window.clearTimeout(timer)
  }, [copiedAll])

  const updateApiKey = (next: string) => {
    setApiKey(next)
    try {
      if (next) window.sessionStorage.setItem(SESSION_KEY_STORAGE, next)
      else window.sessionStorage.removeItem(SESSION_KEY_STORAGE)
    } catch {
      // Ignore storage restrictions.
    }
  }

  const filteredGroups = useMemo(() => {
    const needle = deferredQuery.trim().toLowerCase()
    return doc.groups
      .map((group) => ({
        ...group,
        endpoints: group.endpoints.filter((ep) => {
          if (methodFilter && ep.method !== methodFilter) return false
          if (!needle) return true
          return (
            ep.path.toLowerCase().includes(needle) ||
            ep.operationId.toLowerCase().includes(needle) ||
            ep.description.toLowerCase().includes(needle) ||
            ep.tag.toLowerCase().includes(needle)
          )
        }),
      }))
      .filter((group) => group.endpoints.length > 0)
  }, [doc.groups, deferredQuery, methodFilter])

  const copyAllMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(formatOpenApiMarkdown(doc.spec, origin))
      setCopiedAll(true)
    } catch {
      // Clipboard may be unavailable.
    }
  }

  const appName = doc.appName || project.name

  return (
    <div className="oa-page" data-testid="openapi-view">
      <header className="oa-topbar">
        <div className="oa-topbar-inner">
          <div className="oa-topbar-left">
            <button
              type="button"
              className="oa-menu-btn"
              aria-label="Toggle API navigation"
              onClick={() => setDrawerOpen((v) => !v)}
            >
              <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.85} strokeLinecap="round">
                <path d="M4 7h16M4 12h16M4 17h16" />
              </svg>
            </button>
            <a href="/" className="oa-brand">
              <AppLogo size={24} />
              <span>{appName}</span>
            </a>
            <span className="oa-badge-pill oa-hide-mobile">API</span>
            <span className="oa-badge-pill oa-hide-mobile">OAS {doc.spec.openapi}</span>
          </div>

          <div className="oa-topbar-actions">
            {hasDocs ? (
              <a href="/docs" className="oa-nav-link oa-hide-mobile">
                Docs
              </a>
            ) : null}
            <a href="/openapi.json" className="oa-btn oa-hide-mobile" data-testid="openapi-json-link">
              openapi.json
            </a>
            <button
              type="button"
              className="oa-btn"
              onClick={() => void copyAllMarkdown()}
              data-testid="openapi-copy-markdown"
            >
              {copiedAll ? 'Copied Markdown' : 'Copy for LLM'}
            </button>
          </div>
        </div>
      </header>

      <div className="oa-layout">
        {drawerOpen ? (
          <div className="oa-drawer-backdrop" onClick={() => setDrawerOpen(false)} aria-hidden="true" />
        ) : null}

        <aside
          className={`oa-sidebar${drawerOpen ? ' oa-sidebar-open' : ''}`}
          aria-label="API endpoints"
        >
          <div className="oa-sidebar-search">
            <svg
              width={14}
              height={14}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.9}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="oa-sidebar-search-icon"
              aria-hidden="true"
            >
              <circle cx={11} cy={11} r={7} />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter endpoints…"
              aria-label="Filter API endpoints"
              className="oa-sidebar-input"
              data-testid="openapi-search"
            />
            <span className="oa-kbd">⌘K</span>
          </div>

          <div className="oa-method-pills" role="group" aria-label="Filter by HTTP method">
            <button
              type="button"
              className={`oa-pill${methodFilter === '' ? ' oa-pill-active' : ''}`}
              onClick={() => setMethodFilter('')}
            >
              All ({doc.totalEndpoints})
            </button>
            {doc.methods.map((method) => (
              <button
                key={method}
                type="button"
                className={`oa-pill${methodFilter === method ? ' oa-pill-active' : ''}`}
                onClick={() => setMethodFilter(methodFilter === method ? '' : method)}
              >
                {method}
              </button>
            ))}
          </div>

          <nav aria-label="Endpoint groups">
            {filteredGroups.map((group) => (
              <div key={group.tag} className="oa-nav-group">
                <h2 className="oa-nav-group-title">{group.label}</h2>
                <ul className="oa-nav-list">
                  {group.endpoints.map((ep) => (
                    <li key={ep.id}>
                      <a
                        href={`#${ep.id}`}
                        className={`oa-nav-item${activeId === ep.id ? ' oa-nav-item-active' : ''}`}
                        onClick={() => {
                          setActiveId(ep.id)
                          setDrawerOpen(false)
                        }}
                      >
                        <span className={`oa-method oa-method-${ep.method.toLowerCase()}`}>{ep.method}</span>
                        <span className="oa-nav-path">
                          {ep.path.replace(/^\/api\//, '').replace(new RegExp(`^${group.tag}/`), '')}
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </aside>

        <main className="oa-main">
          <section className="oa-hero">
            <div className="oa-hero-eyebrow">
              <span className="oa-badge-pill">OpenAPI {doc.spec.openapi}</span>
              <span className="oa-badge-pill">v{doc.version}</span>
              <span className="oa-badge-pill">{doc.totalEndpoints} endpoints</span>
            </div>
            <h1 data-testid="openapi-heading">{appName} API Reference</h1>
            <p className="oa-hero-desc">{doc.description}</p>

            <div className="oa-meta-grid">
              <div className="oa-meta-card">
                <span className="oa-meta-label">Base URL</span>
                <span className="oa-meta-value">{origin}</span>
              </div>

              <div className="oa-meta-card">
                <label className="oa-meta-label" htmlFor="oa-bearer-key">
                  Bearer Token (Session Only)
                </label>
                <div className="oa-meta-row">
                  <input
                    id="oa-bearer-key"
                    type="password"
                    value={apiKey}
                    onChange={(e) => updateApiKey(e.target.value)}
                    placeholder="mcp_sk_..."
                    autoComplete="off"
                    className="oa-auth-input"
                  />
                  {apiKey ? (
                    <button type="button" className="oa-btn" onClick={() => updateApiKey('')}>
                      Clear
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="oa-meta-card">
                <span className="oa-meta-label">Machine &amp; LLM Feeds</span>
                <div className="oa-meta-links">
                  <a href="/openapi.json" className="oa-inline-link">
                    /openapi.json
                  </a>
                  <a href="/openapi.md" className="oa-inline-link">
                    /openapi.md
                  </a>
                  <a href="/llms.txt" className="oa-inline-link">
                    /llms.txt
                  </a>
                </div>
              </div>
            </div>
          </section>

          {filteredGroups.length > 0 ? (
            filteredGroups.map((group) => (
              <section key={group.tag} className="oa-tag-section" aria-labelledby={`tag-${group.tag}`}>
                <h2 id={`tag-${group.tag}`} className="oa-tag-heading">
                  <span>{group.label}</span>
                  <span className="oa-tag-count">
                    {group.endpoints.length} {group.endpoints.length === 1 ? 'endpoint' : 'endpoints'}
                  </span>
                </h2>
                {group.endpoints.map((ep) => (
                  <EndpointSection key={ep.id} endpoint={ep} origin={origin} apiKey={apiKey} />
                ))}
              </section>
            ))
          ) : (
            <section className="oa-empty">
              <h2>No matching endpoints</h2>
              <p>
                {doc.totalEndpoints === 0
                  ? 'Expose Convex functions with platforms: true or platforms: { api: true } to populate the OpenAPI spec.'
                  : 'Try clearing your filter or switching HTTP methods.'}
              </p>
              {(query || methodFilter) ? (
                <button
                  type="button"
                  className="oa-btn"
                  onClick={() => {
                    setQuery('')
                    setMethodFilter('')
                  }}
                >
                  Clear filters
                </button>
              ) : null}
            </section>
          )}
        </main>
      </div>
    </div>
  )
}
