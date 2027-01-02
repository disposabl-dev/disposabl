import type { EmailAuthApi } from '@disposabl/kit/client/auth'
import { useAppScheme } from '@disposabl/kit/client/auth/hooks'
import type { FeedbackApi } from '@disposabl/kit/client/feedback'
import { usePaymentStatus } from '@disposabl/kit/client/payments'
import { SettingsRow, SettingsSection, SettingsSheet } from '@disposabl/kit/client/settings'
import { Switch } from '@disposabl/kit/client/ui'
import { useQuery } from 'convex/react'
import { One, platform, useWindowSize } from 'one'
import { useEffect, useState } from 'react'
import { api as backendApi } from '../../../../packages/backend/convex/_generated/api'
import { plans } from '../../../../payments'
import { useAnalyticsOptOut } from '../../lib/analytics'
import { paymentsEnabled } from '../../lib/features'
import {
  getMobileSettingsItem,
  subscribeMobileSettingsItem,
} from '../../lib/mobileSettingsRegistry'
import { hapticSelection } from '../../lib/native'
import { DELETE_ACCOUNT_DESCRIPTION } from '../auth/AccountActions'
import { ModalClose, ModalCloseSpacer } from '../ui/modal-close'

function useSheetChrome() {
  const { value } = useAppScheme()
  const { height } = useWindowSize()
  return {
    contentClassName: `mobile-${value} bg-background`,
    contentStyle:
      platform === 'ios' && height > 0 ? { minHeight: Math.round(height * 0.92) } : undefined,
  }
}

function BillingRow({ haptics, onOpen }: { haptics: boolean; onOpen: () => void }) {
  const s = usePaymentStatus()
  const plan = plans.find((x) => x.id === s?.plan)
  return (
    <SettingsRow
      label="Plans & credits"
      trailing={
        <span className="text-sm tabular-nums">
          {s
            ? `${plan ? `${plan.name} · ` : ''}${Math.floor(s.credits).toLocaleString()} cr`
            : 'Manage'}
        </span>
      }
      chevron
      hapticsEnabled={haptics}
      onHaptic={hapticSelection}
      onClick={onOpen}
    />
  )
}

export type MobileSettingsSheetProps = {
  open: boolean
  onOpenChange: (o: boolean) => void
  api?: EmailAuthApi
  feedback?: FeedbackApi
  site?: string
  signedIn?: boolean
  haptics: boolean
  onHapticsChange: (e: boolean) => void
  onOpenLogin?: () => void
  onOpenPlans?: () => void
}

function SettingsSheetBody(p: MobileSettingsSheetProps & { accountLabel?: string }) {
  const chrome = useSheetChrome()
  const analyticsPrivacy = useAnalyticsOptOut()
  const [extra, setExtra] = useState(getMobileSettingsItem)

  useEffect(() => {
    const sync = () => setExtra(getMobileSettingsItem())
    sync()
    return subscribeMobileSettingsItem(sync)
  }, [])

  const after = (fn: () => void) => {
    p.onOpenChange(false)
    setTimeout(fn, 120)
  }

  const showPlansSection = Boolean(p.signedIn && ((paymentsEnabled && p.onOpenPlans) || extra))

  return (
    <SettingsSheet
      open={p.open}
      onOpenChange={p.onOpenChange}
      api={p.api}
      accountLabel={p.accountLabel}
      feedback={p.feedback}
      site={p.site}
      signedIn={p.signedIn}
      paymentsEnabled={paymentsEnabled}
      onOpenLogin={p.onOpenLogin}
      snapPoints={[0.93]}
      contentClassName={chrome.contentClassName}
      contentStyle={chrome.contentStyle}
      closeButton={<ModalClose onClose={() => p.onOpenChange(false)} label="Close" />}
      headerRight={<ModalCloseSpacer />}
      maskIdentity
      hapticsEnabled={p.haptics}
      onRowHaptic={hapticSelection}
      plansSection={
        showPlansSection ? (
          <SettingsSection divided>
            {paymentsEnabled && p.onOpenPlans ? (
              <BillingRow haptics={p.haptics} onOpen={() => after(p.onOpenPlans!)} />
            ) : null}
            {extra ? (
              <SettingsRow
                label={extra.label}
                trailing={
                  extra.summary ? <span className="text-sm">{extra.summary}</span> : undefined
                }
                chevron
                hapticsEnabled={p.haptics}
                onHaptic={hapticSelection}
                onClick={() => after(extra.onOpen)}
              />
            ) : null}
          </SettingsSection>
        ) : null
      }
      appearanceRows={
        <>
          <SettingsRow
            label="Haptic feedback"
            trailing={
              <Switch
                aria-label="Haptic feedback"
                checked={p.haptics}
                onCheckedChange={(n) => {
                  p.onHapticsChange(n)
                  if (n) One.Haptics.selection()
                }}
              />
            }
          />
          {analyticsPrivacy.enabled ? (
            <SettingsRow
              label="Usage analytics & crash reports"
              subtitle="Share anonymous usage and crash diagnostics"
              trailing={
                <Switch
                  aria-label="Usage analytics & crash reports"
                  checked={!analyticsPrivacy.optedOut}
                  onCheckedChange={(enabled) => {
                    if (p.haptics) hapticSelection()
                    analyticsPrivacy.setOptedOut(!enabled)
                  }}
                />
              }
            />
          ) : null}
        </>
      }
      confirmDelete="dialog"
      deleteAccount={backendApi.users.deleteAccount}
      deleteDescription={DELETE_ACCOUNT_DESCRIPTION}
    />
  )
}

function AccountSettingsSheet(p: MobileSettingsSheetProps & { api: EmailAuthApi }) {
  const account = useQuery(p.api.account, p.signedIn ? {} : 'skip')
  return <SettingsSheetBody {...p} accountLabel={account?.label} />
}

export function MobileSettingsSheet(p: MobileSettingsSheetProps) {
  return p.api ? <AccountSettingsSheet {...p} api={p.api} /> : <SettingsSheetBody {...p} />
}
