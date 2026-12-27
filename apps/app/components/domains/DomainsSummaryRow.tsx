import { useQuery } from 'convex/react'
import { Badge } from '@disposabl/kit/client/ui'
import { cn } from '@disposabl/kit/client/ui/utils'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import {
  domainStatusMeta,
  getDemoDomainsPayload,
  type AppDomainsListPayload,
} from '../../lib/domainsData'
import type { AppItem } from '../../lib/types'
import { Glyph } from '../design/Icons'
import { useIsLiveApp } from '../shared/SettingRow'

const VARIANT = { emerald: 'success', amber: 'warning', neutral: 'secondary' } as const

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
  const unverified = domains.filter((d) => d.status === 'unverified').length
  const meta = primary ? domainStatusMeta(primary.status) : null
  const subline = primary
    ? domains.length > 1
      ? `${domains.length} domains${unverified > 0 ? ` · ${unverified} unverified` : ''}`
      : primary.status === 'verified'
        ? 'Convex · Verified'
        : 'Add DNS records to verify'
    : 'Search or link a domain'

  return (
    <button
      type="button"
      className={cn(
        'box-border flex min-h-[46px] w-full cursor-pointer items-center justify-between gap-2.5 rounded-[13px] border px-3 py-2.5 text-start font-sans text-ds-ink select-none transition-colors duration-[140ms] ease-ds motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus',
        unverified > 0 && !primary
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
            {primary ? primary.domain : 'Custom Domain'}
          </span>
        </div>
        <span className="min-w-0 truncate ps-[21px] text-[11.5px] text-ds-ink-muted">
          {subline}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Badge variant={meta ? VARIANT[meta.tone] : 'secondary'}>{meta ? meta.label : 'Add'}</Badge>
        <Glyph name="chevron-right" size={14} color="var(--ds-ink-muted)" />
      </div>
    </button>
  )
}

function LiveRow({ app, onOpenDomains }: { app: AppItem; onOpenDomains: () => void }) {
  const live = useQuery(api.domains.index.list, { appId: app._id as Id<'apps'> }) as
    AppDomainsListPayload | null | undefined
  return <SummaryContent app={app} payload={live} onOpenDomains={onOpenDomains} />
}

export function DomainsSummaryRow({
  app,
  onOpenDomains,
}: {
  app: AppItem
  onOpenDomains: () => void
}) {
  const live = useIsLiveApp(app)
  if ((app.access ?? 'owner') !== 'owner') return null
  return live ? (
    <LiveRow app={app} onOpenDomains={onOpenDomains} />
  ) : (
    <SummaryContent
      app={app}
      payload={getDemoDomainsPayload(app._id, app.slug)}
      onOpenDomains={onOpenDomains}
    />
  )
}
