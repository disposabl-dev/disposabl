import { useQuery } from 'convex/react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import {
  domainStatusMeta,
  getDemoDomainsPayload,
  type AppDomainsListPayload,
} from '../../lib/domainsData'
import type { AppItem } from '../../lib/types'
import { canUseLiveConvex } from '../../lib/workspaceData'
import { Glyph } from '../design/Icons'

function SummaryContent({
  app,
  payload,
  onOpenDomains,
}: {
  app: AppItem
  payload: AppDomainsListPayload | null | undefined
  onOpenDomains: () => void
}) {
  const domains = payload?.domains ?? []
  const primary = domains.find((d) => d.status === 'verified') ?? domains[0]
  const unverifiedCount = domains.filter((d) => d.status === 'unverified').length
  const statusMeta = primary ? domainStatusMeta(primary.status) : null

  const headline = primary ? primary.domain : 'Custom Domain'
  const subline = primary
    ? domains.length > 1
      ? `${domains.length} domains${unverifiedCount > 0 ? ` · ${unverifiedCount} unverified` : ''}`
      : primary.status === 'verified'
        ? 'Convex · Verified'
        : 'Add DNS records to verify'
    : 'Search or link a domain'

  return (
    <button
      type="button"
      className={`ds-btn ds-publish-summary${unverifiedCount > 0 && !primary ? ' is-review' : ''}`}
      aria-label={`Manage custom domains for ${app.name}`}
      onClick={onOpenDomains}
    >
      <div className="ds-col" style={{ gap: 2, minWidth: 0, flex: 1 }}>
        <div className="ds-row" style={{ gap: 7, minWidth: 0 }}>
          <Glyph
            name="globe"
            size={14}
            color={primary?.status === 'verified' ? 'var(--ds-emerald)' : 'var(--ds-ink-secondary)'}
          />
          <span
            className={`ds-truncate${primary ? ' ds-mono' : ''}`}
            style={{ fontSize: 13.5, fontWeight: 620 }}
          >
            {headline}
          </span>
        </div>
        <span
          className="ds-truncate"
          style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)', paddingLeft: 21 }}
        >
          {subline}
        </span>
      </div>

      <div className="ds-row" style={{ gap: 6, flexShrink: 0 }}>
        {statusMeta ? (
          <span className={`ds-publish-pill is-${statusMeta.tone}`}>{statusMeta.label}</span>
        ) : (
          <span className="ds-publish-pill is-neutral">Add</span>
        )}
        <Glyph name="chevron-right" size={14} color="var(--ds-ink-muted)" />
      </div>
    </button>
  )
}

function LiveDomainsSummaryRow({
  app,
  onOpenDomains,
}: {
  app: AppItem
  onOpenDomains: () => void
}) {
  const live = useQuery(api.v2.domains.index.list, {
    appId: app._id as Id<'apps'> | Id<'v2Apps'>,
  })
  return (
    <SummaryContent
      app={app}
      payload={live as AppDomainsListPayload | null | undefined}
      onOpenDomains={onOpenDomains}
    />
  )
}

export function DomainsSummaryRow({
  app,
  isDemo,
  isAuthenticated,
  onOpenDomains,
}: {
  app: AppItem
  isDemo: boolean
  isAuthenticated: boolean
  onOpenDomains: () => void
}) {
  if ((app.access ?? 'owner') !== 'owner') {
    return null
  }
  if (
    !isDemo &&
    isAuthenticated &&
    canUseLiveConvex() &&
    !app._id.startsWith('sample_') &&
    !app._id.startsWith('local_')
  ) {
    return <LiveDomainsSummaryRow app={app} onOpenDomains={onOpenDomains} />
  }
  return (
    <SummaryContent
      app={app}
      payload={getDemoDomainsPayload(app._id, app.slug)}
      onOpenDomains={onOpenDomains}
    />
  )
}
