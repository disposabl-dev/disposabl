import { ModalClose } from '../ui/modal-close'
import { useAction, useQuery } from 'convex/react'
import { Dialog, SafeArea, Scroll } from 'one/ui'
import { useMemo, useState } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import {
  demoLinkDomain,
  demoRemoveDomain,
  demoSearchDomains,
  getDemoDomainsPayload,
  type AppDomainsListPayload,
} from '../../lib/domainsData'
import { copyText, hapticSelection, openExternalUrl } from '../../lib/native'
import type { AppItem } from '../../lib/types'
import { canUseLiveConvex } from '../../lib/workspaceData'
import { Glyph } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'
import { DomainsView } from './DomainsView'

function DomainsSheetFrame({
  open,
  onOpenChange,
  app,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
  children: React.ReactNode
}) {
  return (
    <Dialog.Root open={open} presentation="adaptive" onOpenChange={onOpenChange}>
      <Dialog.Viewport>
        <Dialog.Backdrop className="ds-dialog-backdrop" />
        <Dialog.Popup
          className="ds-dialog-popup"
          aria-label={`Custom domains for ${app.name}`}
          style={{
            maxWidth: 540,
            height: 'min(680px, 86vh)',
            maxHeight: '86vh',
            padding: 0,
            gap: 0,
            overflow: 'hidden',
          }}
        >
          <SafeArea.View
            edges={['left', 'right', 'bottom']}
            style={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            <div className="ds-row-between" style={{ padding: '16px 20px 12px', flexShrink: 0 }}>
              <div className="ds-row" style={{ gap: 8, minWidth: 0 }}>
                <Glyph name="globe" size={16} color="var(--ds-ink-secondary)" />
                <div className="ds-col" style={{ minWidth: 0, gap: 2 }}>
                  <Dialog.Title className="ds-modal-title">Domains</Dialog.Title>
                  <span
                    className="ds-truncate"
                    style={{ fontSize: 12, color: 'var(--ds-ink-muted)', maxWidth: 220 }}
                  >
                    {app.name}
                  </span>
                </div>
              </div>
              <ModalClose onClose={() => onOpenChange(false)} label="Close domains" />
            </div>

            <Scroll style={{ flex: 1, minHeight: 0 }} keyboardDismissMode="interactive">
              <div className="ds-col" style={{ padding: '0 20px 20px', gap: 12 }}>
                {children}
              </div>
            </Scroll>
          </SafeArea.View>
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}

function LiveDomainsModal({
  open,
  onOpenChange,
  app,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
}) {
  const { showToast } = useWorkspace()
  const appId = app._id as Id<'apps'> | Id<'v2Apps'>
  const payload = useQuery(api.v2.domains.index.list, { appId }) as
    AppDomainsListPayload | null | undefined
  const searchAction = useAction(api.v2.domains.index.search)
  const linkAction = useAction(api.v2.domains.index.link)
  const removeAction = useAction(api.v2.domains.index.remove)

  const actions = useMemo(
    () => ({
      search: (query: string) => searchAction({ query }),
      link: (domain: string) => linkAction({ appId, domain }),
      remove: (domainId: string, domain: string) =>
        removeAction({ appId, domainId: domainId as Id<'v2Domains'>, domain }),
      copyText: async (text: string) => {
        await copyText(text)
        hapticSelection()
      },
      openUrl: (url: string) => openExternalUrl(url),
      notify: (msg: string, tone?: 'success' | 'neutral' | 'error') => showToast(msg, tone),
    }),
    [appId, linkAction, removeAction, searchAction, showToast],
  )

  return (
    <DomainsSheetFrame open={open} onOpenChange={onOpenChange} app={app}>
      <DomainsView appName={app.name} appSlug={app.slug} data={payload} actions={actions} />
    </DomainsSheetFrame>
  )
}

function DemoDomainsModal({
  open,
  onOpenChange,
  app,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
}) {
  const { showToast } = useWorkspace()
  const [tick, setTick] = useState(0)
  const payload = useMemo(() => {
    void tick
    return getDemoDomainsPayload(app._id, app.slug)
  }, [app._id, app.slug, tick])

  const actions = useMemo(
    () => ({
      search: async (query: string) => {
        const res = demoSearchDomains(query)
        setTick((n) => n + 1)
        return res
      },
      link: async (domain: string) => {
        const res = demoLinkDomain(app._id, app.slug, domain)
        setTick((n) => n + 1)
        return res
      },
      remove: async (domainId: string) => {
        demoRemoveDomain(app._id, domainId)
        setTick((n) => n + 1)
      },
      copyText: async (text: string) => {
        await copyText(text)
        hapticSelection()
      },
      openUrl: (url: string) => openExternalUrl(url),
      notify: (msg: string, tone?: 'success' | 'neutral' | 'error') => showToast(msg, tone),
    }),
    [app._id, app.slug, showToast],
  )

  return (
    <DomainsSheetFrame open={open} onOpenChange={onOpenChange} app={app}>
      <DomainsView appName={app.name} appSlug={app.slug} data={payload} actions={actions} />
    </DomainsSheetFrame>
  )
}

export function DomainsModal({
  open,
  onOpenChange,
  app,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
}) {
  const { isDemo, isAuthenticated } = useWorkspace()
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
    return <LiveDomainsModal open={open} onOpenChange={onOpenChange} app={app} />
  }
  return <DemoDomainsModal open={open} onOpenChange={onOpenChange} app={app} />
}
