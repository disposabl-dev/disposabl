import { useAction, useQuery } from 'convex/react'
import { useMemo } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import { getDemoDomainsPayload, type AppDomainsListPayload } from '../../lib/domainsData'
import { copyText, hapticSelection, openExternalUrl } from '../../lib/native'
import type { AppItem } from '../../lib/types'
import { Glyph } from '../design/Icons'
import { ModalShell } from '../shared/ModalShell'
import { useIsLiveApp } from '../shared/SettingRow'
import { useWorkspaceActions } from '../shell/WorkspaceContext'
import { DomainsView } from './DomainsView'

function LiveDomainsBody({ app }: { app: AppItem }) {
  const { showToast } = useWorkspaceActions()
  const appId = app._id as Id<'apps'>
  const data = useQuery(api.domains.index.list, { appId }) as
    AppDomainsListPayload | null | undefined
  const search = useAction(api.domains.index.search)
  const link = useAction(api.domains.index.link)
  const remove = useAction(api.domains.index.remove)
  const actions = useMemo(
    () => ({
      search: (query: string) => search({ query }),
      link: (domain: string) => link({ appId, domain }),
      remove: (domainId: string, domain: string) =>
        remove({ appId, domainId: domainId as Id<'domains'>, domain }),
      copyText: async (text: string) => {
        await copyText(text)
        hapticSelection()
      },
      openUrl: openExternalUrl,
      notify: (m: string, tone?: 'success' | 'neutral' | 'error') => showToast(m, tone),
    }),
    [appId, link, remove, search, showToast],
  )
  return <DomainsView appName={app.name} appSlug={app.slug} data={data} actions={actions} />
}

export function DomainsModal(p: {
  open: boolean
  onOpenChange: (o: boolean) => void
  app: AppItem
}) {
  const live = useIsLiveApp(p.app)
  if ((p.app.access ?? 'owner') !== 'owner') return null
  return (
    <ModalShell
      open={p.open}
      onOpenChange={p.onOpenChange}
      ariaLabel={`Custom domains for ${p.app.name}`}
      title="Domains"
      subtitle={p.app.name}
      leading={<Glyph name="globe" size={16} color="var(--muted-foreground)" />}
      closeLabel="Close domains"
      size="md"
      scrollable
      tall
    >
      {live ? (
        <LiveDomainsBody app={p.app} />
      ) : (
        <DomainsView
          appName={p.app.name}
          appSlug={p.app.slug}
          data={getDemoDomainsPayload(p.app._id, p.app.slug)}
        />
      )}
    </ModalShell>
  )
}
