import { usePaymentsSession } from '@disposabl/kit/client/payments'
import { isSubscription, plans, topups, type Product } from '../../../../payments'
import { One, platform } from 'one'
import { useEffect, useMemo, useRef, useState } from 'react'
import { hapticImpact, openExternalUrl } from '../../lib/native'
import { DisposablInlineLoader, DisposablMark } from '../design/Brand'
import { Glyph } from '../design/Icons'
import {
  useWorkspaceActions,
  useWorkspaceApps,
  useWorkspaceBilling,
} from '../shell/WorkspaceContext'

const IS_MOBILE = platform === 'ios' || platform === 'android'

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
      <div className="ds-gate-collapsed">
        <div className="ds-row" style={{ gap: 8, minWidth: 0 }}>
          <span className="ds-gate-done-icon" aria-hidden="true">
            <Glyph name="check" size={12} />
          </span>
          <span style={{ fontSize: 13.5, fontWeight: 560, color: 'var(--ds-ink)' }}>
            {connectedLabel ? `${name} connected (${connectedLabel})` : `${name} connected`}
          </span>
        </div>
      </div>
    )
  }

  return (
    <div className="ds-col" style={{ gap: 10 }}>
      <div className="ds-chat-assistant-body" style={{ fontSize: 15 }}>
        <strong style={{ fontWeight: 650 }}>{headline}</strong>{' '}
        <span style={{ color: 'var(--ds-ink-secondary)' }}>{subtitle}</span>
      </div>

      <div className="ds-gate-action-row">
        <button
          type="button"
          className="ds-btn ds-primary-pill"
          disabled={busy}
          onClick={() => void startOrReopen(false)}
          style={{ minHeight: 42, padding: '0 16px', borderRadius: 12, gap: 8 }}
        >
          {busy ? <DisposablInlineLoader /> : <Glyph name={provider} size={15} />}
          <span>
            {busy ? `Opening ${name}…` : pendingUrl ? `Open ${name} link again` : `Connect ${name}`}
          </span>
        </button>

        {pendingUrl ? (
          <button
            type="button"
            className="ds-btn ds-secondary-pill"
            disabled={busy}
            onClick={() => void startOrReopen(true)}
            style={{ minHeight: 42, padding: '0 13px', borderRadius: 12, fontSize: 13 }}
          >
            <span>New link</span>
          </button>
        ) : null}
      </div>

      {pendingUrl ? (
        <span className="ds-gate-waiting" role="status">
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
      <div className="ds-gate-collapsed">
        <div className="ds-row" style={{ gap: 8, minWidth: 0 }}>
          <span className="ds-gate-done-icon" aria-hidden="true">
            <Glyph name="check" size={12} />
          </span>
          <span style={{ fontSize: 13.5, fontWeight: 560, color: 'var(--ds-ink)' }}>
            {autoStartedRef.current
              ? 'GitHub & Convex connected · Starting your build…'
              : 'GitHub & Convex connected · Your data stays in your control'}
          </span>
        </div>
      </div>
    )
  }

  return (
    <div className="ds-col" style={{ gap: 10 }} role="region" aria-label="Connect accounts">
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
      <div className="ds-col" style={{ gap: 12 }}>
        <div className="ds-gate-collapsed">
          <div className="ds-row" style={{ gap: 8, minWidth: 0 }}>
            <span className="ds-gate-done-icon" aria-hidden="true">
              <Glyph name="check" size={12} />
            </span>
            <span style={{ fontSize: 13.5, fontWeight: 560, color: 'var(--ds-ink)' }}>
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
    <div className="ds-col" style={{ gap: 10 }} role="region" aria-label="Choose a plan or top up">
      <div className="ds-chat-assistant-body" style={{ fontSize: 15 }}>
        {heading}
      </div>

      {storeSession?.notice ? (
        <div className="ds-gate-notice" role="status">
          {storeSession.notice}
        </div>
      ) : null}

      <div className="ds-col" style={{ gap: 8, maxWidth: 420 }}>
        {upgradePlans.map((plan) => {
          const isFeatured = upgradePlans.length > 1 && plan.id === highestPlanId
          const isLoading = pendingProductId === plan.id
          const cta = isExistingSubscriber ? `Upgrade · ${priceLabel(plan)}` : priceLabel(plan)
          return (
            <button
              key={plan.id}
              type="button"
              className={`ds-btn ds-gate-plan${isFeatured ? ' is-featured' : ''}`}
              disabled={busy}
              aria-label={`${plan.name} — ${cta}`}
              onClick={() => void handleSelectProduct(plan)}
            >
              <div className="ds-col" style={{ gap: 2, minWidth: 0, flex: 1, textAlign: 'left' }}>
                <div className="ds-row" style={{ gap: 6 }}>
                  <DisposablMark size={15} />
                  <strong style={{ fontSize: 14.5, fontWeight: 660, color: 'var(--ds-ink)' }}>
                    {plan.name}
                  </strong>
                </div>
                <span style={{ fontSize: 12.5, color: 'var(--ds-ink-secondary)' }}>
                  {plan.credits.toLocaleString()} credits / mo
                </span>
              </div>
              <span
                className={
                  isFeatured || upgradePlans.length === 1
                    ? 'ds-btn ds-coral-pill ds-pill-sm'
                    : 'ds-btn ds-secondary-pill ds-pill-sm'
                }
                style={{ minHeight: 36, padding: '0 14px', borderRadius: 10, flexShrink: 0 }}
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
              className={`ds-btn ds-gate-plan${onlyTopup ? ' is-featured' : ''}`}
              disabled={busy}
              aria-label={`${pack.name} — Top up ${priceLabel(pack)}`}
              onClick={() => void handleSelectProduct(pack)}
            >
              <div className="ds-col" style={{ gap: 2, minWidth: 0, flex: 1, textAlign: 'left' }}>
                <strong style={{ fontSize: 14.5, fontWeight: 660, color: 'var(--ds-ink)' }}>
                  {pack.name}
                </strong>
                <span style={{ fontSize: 12.5, color: 'var(--ds-ink-secondary)' }}>
                  {pack.credits.toLocaleString()} credits · One-time
                </span>
              </div>
              <span
                className={
                  onlyTopup
                    ? 'ds-btn ds-coral-pill ds-pill-sm'
                    : 'ds-btn ds-secondary-pill ds-pill-sm'
                }
                style={{ minHeight: 36, padding: '0 14px', borderRadius: 10, flexShrink: 0 }}
              >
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
