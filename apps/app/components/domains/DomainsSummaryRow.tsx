import { useQuery } from 'convex/react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import {
  domainStatusMeta,
  getDemoDomainsPayload,
  type AppDomainsListPayload,
} from '../../lib/domainsData'
import type { AppItem } from '../../lib/types'
import { cn } from '@disposabl/kit/client/ui/utils'
import { canUseLiveConvex } from '../../lib/workspaceData'
import { Glyph } from '../design/Icons'

const STATUS_PILL_BASE =
  'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs leading-[1.4] font-semibold whitespace-nowrap'
const STATUS_PILL_TONE = {
  emerald: 'bg-ds-emerald-soft text-ds-emerald',
  amber: 'bg-ds-amber-soft text-ds-amber',
  neutral: 'bg-ds-neutral-soft text-ds-ink-secondary',
} as const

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
      className={cn(
        'flex min-h-[46px] w-full cursor-pointer items-center justify-between gap-2.5 rounded-[13px] border px-3 py-2.5 text-start font-sans text-ds-ink box-border select-none transition-colors duration-[140ms] ease-ds motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus',
        unverifiedCount > 0 && !primary
          ? 'border-[light-dark(rgba(154,77,4,0.22),rgba(251,191,36,0.26))] bg-ds-amber-soft hover:border-ds-border-strong'
          : 'border-ds-border bg-ds-surface-2 hover:border-ds-border-strong hover:bg-ds-hover',
      )}
      aria-label={`Manage custom domains for ${app.name}`}
      onClick={onOpenDomains}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-[7px]">
          <Glyph
            name="globe"
            size={14}
            color={primary?.status === 'verified' ? 'var(--ds-emerald)' : 'var(--ds-ink-secondary)'}
          />
          <span
            className={cn('min-w-0 truncate text-[13.5px] font-semibold', primary && 'font-mono')}
          >
            {headline}
          </span>
        </div>
        <span className="min-w-0 truncate ps-[21px] text-[11.5px] text-ds-ink-muted">
          {subline}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {statusMeta ? (
          <span className={cn(STATUS_PILL_BASE, STATUS_PILL_TONE[statusMeta.tone])}>
            {statusMeta.label}
          </span>
        ) : (
          <span className={cn(STATUS_PILL_BASE, STATUS_PILL_TONE.neutral)}>Add</span>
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
  const live = useQuery(api.domains.index.list, { appId: app._id as Id<'apps'> })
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
