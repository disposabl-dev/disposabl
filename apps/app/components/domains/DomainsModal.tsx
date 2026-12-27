import { useAction, useQuery } from 'convex/react'
import { useMemo } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import { getDemoDomainsPayload, type AppDomainsListPayload } from '../../lib/domainsData'
import { copyText, hapticSelection, openExternalUrl } from '../../lib/native'
import type { AppItem } from '../../lib/types'
import { Glyph } from '../design/Icons'
import { ModalShell, type AppModalProps } from '../shared/ModalShell'
import { useIsLiveApp } from '../shared/SettingRow'
import { useWorkspaceActions } from '../shell/WorkspaceContext'
import { DomainsView } from './DomainsView'

function LiveDomainsBody({
  app,
  base,
}: {
  app: AppItem
  base: NonNullable<Parameters<typeof DomainsView>[0]['actions']>
}) {
  const appId = app._id as Id<'apps'>
  const data = useQuery(api.domains.index.list, { appId }) as
    AppDomainsListPayload | null | undefined
  const search = useAction(api.domains.index.search)
  const link = useAction(api.domains.index.link)
  const remove = useAction(api.domains.index.remove)
  const actions = useMemo(
    () => ({
      ...base,
      search: (query: string) => search({ query }),
      link: (domain: string) => link({ appId, domain }),
      remove: (domainId: string, domain: string) =>
        remove({ appId, domainId: domainId as Id<'domains'>, domain }),
    }),
    [appId, base, link, remove, search],
  )
  return <DomainsView appName={app.name} appSlug={app.slug} data={data} actions={actions} />
}

export function DomainsModal({ open, onOpenChange, app }: AppModalProps) {
  const live = useIsLiveApp(app)
  const { showToast } = useWorkspaceActions()
  const base = useMemo(
    () => ({
      copyText: async (text: string) => {
        await copyText(text)
        hapticSelection()
      },
      openUrl: openExternalUrl,
      notify: (m: string, tone?: 'success' | 'neutral' | 'error') => showToast(m, tone),
    }),
    [showToast],
  )
  if ((app.access ?? 'owner') !== 'owner') return null
  return (
    <ModalShell
      open={open}
      onOpenChange={onOpenChange}
      ariaLabel={`Custom domains for ${app.name}`}
      title="Domains"
      subtitle={app.name}
      leading={<Glyph name="globe" size={16} color="var(--muted-foreground)" />}
      closeLabel="Close domains"
      size="md"
      scrollable
      tall
    >
      {live ? (
        <LiveDomainsBody app={app} base={base} />
      ) : (
        <DomainsView
          appName={app.name}
          appSlug={app.slug}
          data={getDemoDomainsPayload(app._id, app.slug)}
          actions={base}
        />
      )}
    </ModalShell>
  )
}
