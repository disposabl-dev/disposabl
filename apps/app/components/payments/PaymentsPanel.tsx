import {
  PaymentsProvider,
  usePaymentsSession,
  usePaymentStatus,
  type PaymentsApi,
} from '@disposabl/kit/client/payments'
import { PaymentsPanel as KitPaymentsPanel } from '@disposabl/kit/client/payments/ui'
import { Badge, RollingNumber } from '@disposabl/kit/client/ui'
import { useState, type ReactNode } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import { catalog } from '../../../../payments'
import { createStore } from '../../generated/store'
import { useRefreshOnSpend } from '../../lib/workspaceData'
import { DisposablMark } from '../design/Brand'
import { BRAND_BTN } from '../shared/SettingRow'
import { CreditBreakdown } from './CreditBreakdown'
import { LocalFreeCallout } from './LocalFreeCallout'

export { usePaymentsSession, usePaymentStatus }

export const disposablStore = createStore(catalog)

export const disposablPaymentsApi: PaymentsApi = {
  current: api.payments.current,
  open: api.payments.open,
  prepare: api.payments.prepare,
  sync: api.payments.sync,
}

function SyncPaymentsOnSpend({ enabled }: { enabled: boolean }) {
  const session = usePaymentsSession()
  useRefreshOnSpend(() => session?.refresh(), enabled && Boolean(session))
  return null
}

export const DisposablPaymentsProvider = ({
  enabled = true,
  children,
}: {
  enabled?: boolean
  children: ReactNode
}) => (
  <PaymentsProvider
    api={disposablPaymentsApi}
    catalog={catalog}
    store={disposablStore}
    enabled={enabled}
  >
    <SyncPaymentsOnSpend enabled={enabled} />
    {children}
  </PaymentsProvider>
)

type PanelProps = { defaultExpanded?: boolean; site?: string }

export function PaymentsPanel({ defaultExpanded = true, site }: PanelProps) {
  const existing = usePaymentsSession()
  const [spendTick, setSpendTick] = useState(0)
  useRefreshOnSpend(() => setSpendTick((n) => n + 1), !existing)

  return (
    <KitPaymentsPanel
      catalog={catalog}
      api={disposablPaymentsApi}
      store={disposablStore}
      site={site ?? 'https://www.disposabl.dev'}
      embedded
      defaultExpanded={defaultExpanded}
      balanceLabel="Credits"
      balanceFormatter={(credits) => (
        <RollingNumber
          value={Math.round(Math.max(0, credits))}
          format={(v) => v.toLocaleString()}
        />
      )}
      planIcon={<DisposablMark size={16} />}
      featuredBadge={
        <Badge variant="outline" className="border-brand/40 text-[11px] text-brand">
          Popular
        </Badge>
      }
      brandButtonClassName={BRAND_BTN}
      afterBalanceSlot={<CreditBreakdown />}
      footerSlot={<LocalFreeCallout />}
      extraRefreshKey={!existing ? spendTick : undefined}
    />
  )
}

export default PaymentsPanel
