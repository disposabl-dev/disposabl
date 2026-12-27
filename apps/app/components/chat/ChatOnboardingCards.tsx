import { usePaymentsSession } from '@disposabl/kit/client/payments'
import { isSubscription, plans, topups, type Product } from '../../../../payments'
import { One, platform } from 'one'
import { useEffect, useMemo, useRef, useState } from 'react'
import { hapticImpact, openExternalUrl } from '../../lib/native'
import { cn } from '@disposabl/kit/client/ui/utils'
import { DisposablInlineLoader, DisposablMark } from '../design/Brand'
import { Glyph } from '../design/Icons'
import {
  useWorkspaceActions,
  useWorkspaceApps,
  useWorkspaceBilling,
} from '../shell/WorkspaceContext'

const IS_MOBILE = platform === 'ios' || platform === 'android'
const BTN_BASE =
  'inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 font-sans select-none transition-colors duration-[140ms] ease-ds motion-reduce:transition-none active:opacity-80 disabled:cursor-default disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const GATE_COLLAPSED_CLASS =
  'flex w-full max-w-[440px] items-center justify-between gap-2.5 rounded-[14px] border border-ds-border bg-ds-surface px-[13px] py-2.5 box-border'
const GATE_DONE_ICON_CLASS =
  'inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-ds-emerald-soft text-ds-emerald'
const GATE_PLAN_CLASS = cn(
  BTN_BASE,
  'w-full justify-between gap-3 rounded-xl border bg-ds-surface p-3 text-start hover:bg-ds-hover',
)
const CTA_PILL_BASE =
  'inline-flex min-h-9 shrink-0 items-center justify-center rounded-[10px] px-3.5 text-xs font-medium'
const CTA_CORAL_PILL = cn(CTA_PILL_BASE, 'bg-ds-coral text-ds-accent-ink')
const CTA_SECONDARY_PILL = cn(CTA_PILL_BASE, 'border border-ds-border bg-ds-surface-2 text-ds-ink')

export type ChatGateKind = 'billing' | 'connections' | null

export function parseChatGate(text: string): {
  kind: ChatGateKind
  checkoutUrls: Partial<Record<string, string>>
} {
  if (text.includes('[[disposabl:billing]]') || /out of credits/i.test(text)) {
    const checkoutUrls: Partial<Record<string, string>> = {}
    const taggedMatches = text.matchAll(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)\s*<!--\s*product:([^\s]+)\s*-->/g,
    )
    for (const match of taggedMatches) {
      const url = match[2]
      const productId = match[3]
      if (url && productId) checkoutUrls[productId] = url
    }
    if (!Object.keys(checkoutUrls).length) {
      const fallbackMatches = text.matchAll(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g)
      const allProducts: readonly Product[] = [...plans, ...topups]
      for (const match of fallbackMatches) {
        const label = (match[1] ?? '').toLowerCase()
        const url = match[2]
        if (!url) continue
        const found = allProducts.find((p) => label.includes(p.name.toLowerCase()))
        if (found) checkoutUrls[found.id] = url
      }
    }
    return { kind: 'billing', checkoutUrls }
  }
  if (text.includes('[[disposabl:connections]]')) {
    return { kind: 'connections', checkoutUrls: {} }
  }
  return { kind: null, checkoutUrls: {} }
}

type ProviderKey = 'github' | 'convex'

function SequentialConnectionStep({
  provider,
  connected,
  connectedLabel,
  headline,
  subtitle,
  onConnect,
}: {
  provider: ProviderKey
  connected: boolean
  connectedLabel?: string | null
  headline: string
  subtitle: string
  onConnect: () => Promise<{ url: string; fallbackUrl?: string } | null>
}) {
  const { showToast } = useWorkspaceActions()
  const [busy, setBusy] = useState(false)
  const [pendingUrl, setPendingUrl] = useState<string | null>(null)
  const name = provider === 'github' ? 'GitHub' : 'Convex'

  useEffect(() => {
    if (connected) {
      setPendingUrl(null)
      setBusy(false)
    }
  }, [connected])

  const startOrReopen = async (forceFresh = false) => {
    if (busy) return
    hapticImpact('light')
    if (pendingUrl && !forceFresh) {
      try {
        await openExternalUrl(pendingUrl)
      } catch {
        showToast(`Couldn't open ${name}`, 'error')
      }
      return
    }
    setBusy(true)
    try {
      const flow = await onConnect()
      if (flow?.url) {
        setPendingUrl(flow.url)
        await openExternalUrl(flow.url)
      } else {
        showToast(`Couldn't start ${name} connection`, 'error')
      }
    } catch {
      showToast(`Couldn't connect ${name}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  if (connected) {
    return (
      <div className={GATE_COLLAPSED_CLASS}>
        <div className="flex min-w-0 items-center gap-2">
          <span className={GATE_DONE_ICON_CLASS} aria-hidden="true">
            <Glyph name="check" size={12} />
          </span>
          <span className="text-[13.5px] font-medium text-ds-ink">
            {connectedLabel ? `${name} connected (${connectedLabel})` : `${name} connected`}
          </span>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2.5">
      <div className="wrap-anywhere text-[15px] leading-[1.6] text-ds-ink">
        <strong className="font-semibold">{headline}</strong>{' '}
        <span className="text-ds-ink-secondary">{subtitle}</span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={cn(
            BTN_BASE,
            'min-h-[42px] rounded-xl border-0 bg-ds-inverse px-4 text-[13px] font-medium text-ds-inverse-ink hover:opacity-90',
          )}
          disabled={busy}
          onClick={() => void startOrReopen(false)}
        >
          {busy ? <DisposablInlineLoader /> : <Glyph name={provider} size={15} />}
          <span>
            {busy ? `Opening ${name}…` : pendingUrl ? `Open ${name} link again` : `Connect ${name}`}
          </span>
        </button>

        {pendingUrl ? (
          <button
            type="button"
            className={cn(
              BTN_BASE,
              'min-h-[42px] rounded-xl border border-ds-border bg-ds-surface-2 px-[13px] text-[13px] font-medium text-ds-ink hover:bg-ds-surface-3',
            )}
            disabled={busy}
            onClick={() => void startOrReopen(true)}
          >
            <span>New link</span>
          </button>
        ) : null}
      </div>

      {pendingUrl ? (
        <span className="text-[12.5px] leading-[1.4] text-ds-ink-muted" role="status">
          Waiting for {name} authorization — updates automatically once finished.
        </span>
      ) : null}
    </div>
  )
}

export function ChatConnectionsCard({
  isLatest = false,
  wasBlocked = false,
  onAutoStart,
}: {
  isLatest?: boolean
  wasBlocked?: boolean
  onAutoStart?: () => void
}) {
  const { connections, connectionsLoaded } = useWorkspaceBilling()
  const { chatActive } = useWorkspaceApps()
  const { connectProvider } = useWorkspaceActions()
  const githubReady = Boolean(connections.github)
  const convexReady = Boolean(connections.convex)
  const allReady = connectionsLoaded && githubReady && convexReady

  const seenIncompleteRef = useRef(wasBlocked || (connectionsLoaded && !allReady))
  const autoStartedRef = useRef(false)

  useEffect(() => {
    if (connectionsLoaded && !allReady) {
      seenIncompleteRef.current = true
    }
  }, [connectionsLoaded, allReady])

  useEffect(() => {
    if (
      allReady &&
      isLatest &&
      seenIncompleteRef.current &&
      !autoStartedRef.current &&
      !chatActive &&
      onAutoStart
    ) {
      autoStartedRef.current = true
      onAutoStart()
    }
  }, [allReady, isLatest, chatActive, onAutoStart])

  if (!connectionsLoaded) return null

  if (allReady) {
    return (
      <div className={GATE_COLLAPSED_CLASS}>
        <div className="flex min-w-0 items-center gap-2">
          <span className={GATE_DONE_ICON_CLASS} aria-hidden="true">
            <Glyph name="check" size={12} />
          </span>
          <span className="text-[13.5px] font-medium text-ds-ink">
            {autoStartedRef.current
              ? 'GitHub & Convex connected · Starting your build…'
              : 'GitHub & Convex connected · Your data stays in your control'}
          </span>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2.5" role="region" aria-label="Connect accounts">
      <SequentialConnectionStep
        provider="github"
        connected={githubReady}
        connectedLabel={connections.github?.owner}
        headline="One quick step before we build."
        subtitle="Connect GitHub so every line of code stays in your control."
        onConnect={() => connectProvider('github')}
      />

      {githubReady ? (
        <SequentialConnectionStep
          provider="convex"
          connected={convexReady}
          connectedLabel={connections.convex?.teamSlug}
          headline="Last step."
          subtitle="Connect Convex so your database and auth stay in your control."
          onConnect={() => connectProvider('convex')}
        />
      ) : null}
    </div>
  )
}

export function ChatBillingCard({
  checkoutUrls,
  isLatest = false,
  onAutoStart,
}: {
  checkoutUrls: Partial<Record<string, string>>
  isLatest?: boolean
  onAutoStart?: () => void
}) {
  const { credits, activePlan, connections, connectionsLoaded } = useWorkspaceBilling()
  const { chatActive } = useWorkspaceApps()
  const { openCheckout, refreshBalance, showToast } = useWorkspaceActions()
  const storeSession = usePaymentsSession()
  const [pendingProductId, setPendingProductId] = useState<string | null>(null)
  const [awaitingWebCheckout, setAwaitingWebCheckout] = useState(false)

  const effectiveCredits = storeSession?.status?.credits ?? credits
  const effectivePlanId = storeSession?.status?.plan ?? activePlan
  const paymentComplete = effectiveCredits !== null && effectiveCredits > 0

  // On Web & macOS, sync live balance when returning from Stripe checkout (focus/active/poll)
  useEffect(() => {
    if (IS_MOBILE || !awaitingWebCheckout || paymentComplete) return
    const syncNow = () => void refreshBalance()
    const interval = setInterval(syncNow, 4000)
    const stopTimer = setTimeout(() => setAwaitingWebCheckout(false), 120_000)
    const unsubApp = One.AppState.subscribe((state) => {
      if (state === 'active') syncNow()
    })
    let cleanupDom: (() => void) | undefined
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      const onVis = () => {
        if (document.visibilityState === 'visible') syncNow()
      }
      window.addEventListener('focus', syncNow)
      document.addEventListener('visibilitychange', onVis)
      cleanupDom = () => {
        window.removeEventListener('focus', syncNow)
        document.removeEventListener('visibilitychange', onVis)
      }
    }
    return () => {
      clearInterval(interval)
      clearTimeout(stopTimer)
      unsubApp()
      cleanupDom?.()
    }
  }, [awaitingWebCheckout, paymentComplete, refreshBalance])

  const seenUnpaidRef = useRef(!paymentComplete)
  const autoStartedRef = useRef(false)

  useEffect(() => {
    if (!paymentComplete) seenUnpaidRef.current = true
  }, [paymentComplete])

  const needsConnections = connectionsLoaded && (!connections.github || !connections.convex)

  // If user already had GitHub & Convex connected, auto-start immediately once payment completes
  useEffect(() => {
    if (
      paymentComplete &&
      connectionsLoaded &&
      !needsConnections &&
      isLatest &&
      seenUnpaidRef.current &&
      !autoStartedRef.current &&
      !chatActive &&
      onAutoStart
    ) {
      autoStartedRef.current = true
      onAutoStart()
    }
  }, [paymentComplete, connectionsLoaded, needsConnections, isLatest, chatActive, onAutoStart])

  // Price-driven plan selection (zero hardcoded plan IDs or names)
  const { upgradePlans, highestPlanId, isExistingSubscriber } = useMemo(() => {
    const sorted = [...plans].sort((a, b) => a.dollars - b.dollars)
    const current = sorted.find((p) => p.id === effectivePlanId) ?? null
    const eligible = current ? sorted.filter((p) => p.dollars > current.dollars) : sorted
    const highest = sorted[sorted.length - 1]?.id ?? null
    return {
      upgradePlans: eligible,
      highestPlanId: highest,
      isExistingSubscriber: current !== null,
    }
  }, [effectivePlanId])

  const handleSelectProduct = async (product: Product) => {
    if (pendingProductId || storeSession?.busy) return
    hapticImpact('medium')

    if (IS_MOBILE) {
      if (!storeSession) {
        showToast('Sign in to subscribe or add credits', 'error')
        return
      }
      setPendingProductId(product.id)
      try {
        await storeSession.buy(product)
      } finally {
        setPendingProductId(null)
      }
      return
    }

    setPendingProductId(product.id)
    try {
      const prebuilt = checkoutUrls[product.id]
      if (prebuilt) {
        setAwaitingWebCheckout(true)
        await openExternalUrl(prebuilt)
      } else {
        const url = await openCheckout(product.id)
        if (url) {
          setAwaitingWebCheckout(true)
          await openExternalUrl(url)
        } else {
          showToast('Could not open checkout', 'error')
        }
      }
    } catch {
      showToast('Could not open checkout', 'error')
    } finally {
      setPendingProductId(null)
    }
  }

  const priceLabel = (product: Product) => {
    const suffix = isSubscription(product) ? '/mo' : ''
    if (IS_MOBILE && storeSession?.storeEnabled) {
      const local = storeSession.offers?.[product.id]?.price
      if (local) return `${local}${suffix}`
    }
    return `$${product.dollars}${suffix}`
  }

  if (paymentComplete) {
    return (
      <div className="flex flex-col gap-3">
        <div className={GATE_COLLAPSED_CLASS}>
          <div className="flex min-w-0 items-center gap-2">
            <span className={GATE_DONE_ICON_CLASS} aria-hidden="true">
              <Glyph name="check" size={12} />
            </span>
            <span className="text-[13.5px] font-medium text-ds-ink">
              {autoStartedRef.current
                ? `Payment complete · ${Math.floor(effectiveCredits).toLocaleString()} credits ready · Starting…`
                : `Payment complete · ${Math.floor(effectiveCredits).toLocaleString()} credits ready`}
            </span>
          </div>
        </div>
        {needsConnections ? (
          <ChatConnectionsCard
            isLatest={isLatest}
            wasBlocked={seenUnpaidRef.current}
            onAutoStart={onAutoStart}
          />
        ) : null}
      </div>
    )
  }

  const busy = Boolean(pendingProductId || storeSession?.busy)
  const heading = isExistingSubscriber
    ? upgradePlans.length > 0
      ? 'Out of credits. Upgrade your plan or top up to continue.'
      : 'Out of credits. Add a credit pack to continue.'
    : 'Add credits to start building.'

  return (
    <div className="flex flex-col gap-2.5" role="region" aria-label="Choose a plan or top up">
      <div className="wrap-anywhere text-[15px] leading-[1.6] text-ds-ink">{heading}</div>

      {storeSession?.notice ? (
        <div
          className="rounded-[10px] bg-ds-surface-2 px-[11px] py-[9px] text-[12.5px] text-ds-ink-secondary"
          role="status"
        >
          {storeSession.notice}
        </div>
      ) : null}

      <div className="flex max-w-[420px] flex-col gap-2">
        {upgradePlans.map((plan) => {
          const isFeatured = upgradePlans.length > 1 && plan.id === highestPlanId
          const isLoading = pendingProductId === plan.id
          const cta = isExistingSubscriber ? `Upgrade · ${priceLabel(plan)}` : priceLabel(plan)
          return (
            <button
              key={plan.id}
              type="button"
              className={cn(GATE_PLAN_CLASS, isFeatured ? 'border-ds-ink' : 'border-ds-border')}
              disabled={busy}
              aria-label={`${plan.name} — ${cta}`}
              onClick={() => void handleSelectProduct(plan)}
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-start">
                <div className="flex items-center gap-1.5">
                  <DisposablMark size={15} />
                  <strong className="text-[14.5px] font-semibold text-ds-ink">{plan.name}</strong>
                </div>
                <span className="text-[12.5px] tabular-nums text-ds-ink-secondary">
                  {plan.credits.toLocaleString()} credits / mo
                </span>
              </div>
              <span
                className={
                  isFeatured || upgradePlans.length === 1 ? CTA_CORAL_PILL : CTA_SECONDARY_PILL
                }
              >
                {isLoading ? <DisposablInlineLoader /> : <span>{cta}</span>}
              </span>
            </button>
          )
        })}

        {topups.map((pack, idx) => {
          const isLoading = pendingProductId === pack.id
          const onlyTopup = upgradePlans.length === 0 && idx === 0
          return (
            <button
              key={pack.id}
              type="button"
              className={cn(GATE_PLAN_CLASS, onlyTopup ? 'border-ds-ink' : 'border-ds-border')}
              disabled={busy}
              aria-label={`${pack.name} — Top up ${priceLabel(pack)}`}
              onClick={() => void handleSelectProduct(pack)}
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-start">
                <strong className="text-[14.5px] font-semibold text-ds-ink">{pack.name}</strong>
                <span className="text-[12.5px] tabular-nums text-ds-ink-secondary">
                  {pack.credits.toLocaleString()} credits · One-time
                </span>
              </div>
              <span className={onlyTopup ? CTA_CORAL_PILL : CTA_SECONDARY_PILL}>
                {isLoading ? (
                  <DisposablInlineLoader />
                ) : (
                  <span>{`Top up · ${priceLabel(pack)}`}</span>
                )}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
