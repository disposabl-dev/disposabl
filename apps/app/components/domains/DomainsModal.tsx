import { ModalClose } from '../ui/modal-close'
import { useAction, useMutation, useQuery } from 'convex/react'
import { Dialog, SafeArea, Scroll } from 'one/ui'
import { useMemo, useState } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import {
  demoBuyDomain,
  demoConnectDomain,
  demoRefreshDomains,
  demoRemoveDomain,
  demoSearchDomains,
  demoSetPrimaryDomain,
  getDemoDomainsPayload,
  type AppDomainsListPayload,
  type DomainRoutingMode,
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
  payload,
  onRefreshAll,
  refreshing,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
  payload: AppDomainsListPayload | null | undefined
  onRefreshAll: () => void
  refreshing: boolean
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
              <div className="ds-row" style={{ gap: 8 }}>
                {(payload?.domains.length ?? 0) > 0 ? (
                  <button
                    type="button"
                    className="ds-btn ds-icon-circle-sm"
                    aria-label="Refresh all domains"
                    disabled={refreshing}
                    onClick={onRefreshAll}
                  >
                    <Glyph name="refresh" size={16} />
                  </button>
                ) : null}
                <ModalClose onClose={() => onOpenChange(false)} label="Close domains" />
              </div>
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
  const appId = app._id as Id<'apps'>
  const payload = useQuery(api.domains.index.list, { appId }) as
    AppDomainsListPayload | null | undefined
  const searchAction = useAction(api.domains.index.search)
  const connectAction = useAction(api.domains.index.connect)
  const buyAction = useAction(api.domains.index.buy)
  const refreshAction = useAction(api.domains.index.refresh)
  const setPrimaryMutation = useMutation(api.domains.index.setPrimary)
  const removeAction = useAction(api.domains.index.remove)
  const [refreshing, setRefreshing] = useState(false)

  const actions = useMemo(
    () => ({
      search: (query: string) => searchAction({ query }),
      connect: (domain: string, routingMode?: DomainRoutingMode) =>
        connectAction({ appId, domain, ...(routingMode ? { routingMode } : {}) }),
      buy: (domain: string, maxPriceCents?: number, routingMode?: DomainRoutingMode) =>
        buyAction({
          appId,
          domain,
          ...(maxPriceCents !== undefined ? { maxPriceCents } : {}),
          ...(routingMode ? { routingMode } : {}),
        }),
      refresh: (domainId?: string, syncConvex?: boolean) =>
        refreshAction({
          appId,
          ...(domainId ? { domainId: domainId as Id<'appDomains'> } : {}),
          ...(syncConvex ? { syncConvex: true } : {}),
        }),
      setPrimary: (domainId: string) =>
        setPrimaryMutation({ appId, domainId: domainId as Id<'appDomains'> }),
      remove: (domainId: string) => removeAction({ appId, domainId: domainId as Id<'appDomains'> }),
      copyText: async (text: string) => {
        await copyText(text)
        hapticSelection()
      },
      openUrl: (url: string) => openExternalUrl(url),
      notify: (msg: string, tone?: 'success' | 'neutral' | 'error') => showToast(msg, tone),
    }),
    [
      appId,
      buyAction,
      connectAction,
      refreshAction,
      removeAction,
      searchAction,
      setPrimaryMutation,
      showToast,
    ],
  )

  return (
    <DomainsSheetFrame
      open={open}
      onOpenChange={onOpenChange}
      app={app}
      payload={payload}
      refreshing={refreshing}
      onRefreshAll={() => {
        if (refreshing) return
        setRefreshing(true)
        void actions
          .refresh()
          .then(() => showToast('Domains refreshed', 'success'))
          .catch(() => showToast('Refresh failed', 'error'))
          .finally(() => setRefreshing(false))
      }}
    >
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
  const [refreshing, setRefreshing] = useState(false)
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
      connect: async (domain: string, routingMode?: DomainRoutingMode) => {
        const res = demoConnectDomain(app._id, app.slug, domain, routingMode ?? 'gateway')
        setTick((n) => n + 1)
        return res
      },
      buy: async (domain: string, maxPriceCents?: number) => {
        const res = demoBuyDomain(app._id, app.slug, domain, maxPriceCents ?? 1408)
        setTick((n) => n + 1)
        return res
      },
      refresh: async (domainId?: string) => {
        const res = demoRefreshDomains(app._id, app.slug, domainId)
        setTick((n) => n + 1)
        return res
      },
      setPrimary: async (domainId: string) => {
        demoSetPrimaryDomain(app._id, domainId)
        setTick((n) => n + 1)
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
    <DomainsSheetFrame
      open={open}
      onOpenChange={onOpenChange}
      app={app}
      payload={payload}
      refreshing={refreshing}
      onRefreshAll={() => {
        setRefreshing(true)
        void actions.refresh().finally(() => {
          setRefreshing(false)
          showToast('Domains refreshed', 'success')
        })
      }}
    >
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
  if (!isDemo && app.isV2) {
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
