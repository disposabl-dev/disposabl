import { usePaymentsSession } from '@disposabl/kit/client/payments'
import { cn } from '@disposabl/kit/client/ui/utils'
import { One, platform } from 'one'
import { useEffect, useMemo, useRef, useState } from 'react'
import { isSubscription, plans, topups, type Product } from '../../../../payments'
import {
  parseChatGate,
  stripPostHogGateMarker,
  type ChatGateKind,
  type ReconnectProvider,
} from '../../lib/chatGate'
import { hapticImpact, navigateCheckoutUrl, openExternalUrl } from '../../lib/native'
import { DisposablInlineLoader, DisposablMark } from '../design/Brand'
import { Glyph } from '../design/Icons'
import {
  useWorkspaceActions,
  useWorkspaceApps,
  useWorkspaceBilling,
} from '../shell/WorkspaceContext'

const IS_MOBILE = platform === 'ios' || platform === 'android'
const BTN =
  'inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 font-sans select-none transition-colors duration-[140ms] ease-ds motion-reduce:transition-none active:opacity-80 disabled:cursor-default disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const PLAN_BTN = cn(
  BTN,
  'min-h-11 w-full flex-wrap justify-between gap-3 rounded-xl border bg-ds-surface p-3 text-start hover:bg-ds-hover sm:flex-nowrap',
)
const PILL =
  'inline-flex min-h-9 shrink-0 items-center justify-center rounded-[10px] px-3.5 text-xs font-medium'

const CONN_COPY = {
  github: [
    'GitHub',
    'One quick step before we build.',
    'Connect GitHub so every line of code stays in your control.',
  ],
  convex: [
    'Convex',
    'Last step.',
    'Connect Convex so your database and auth stay in your control.',
  ],
  posthog: [
    'PostHog',
    'Connect PostHog for analytics.',
    'Authorize PostHog so Disposabl automatically creates your project, syncs keys, and configures Convex Pro streams.',
  ],
} as const

export { parseChatGate, stripPostHogGateMarker, type ChatGateKind, type ReconnectProvider }

const GateDone = ({ text }: { text: string }) => (
  <div className="flex w-full max-w-[440px] items-center justify-between gap-2.5 rounded-[14px] border border-ds-border bg-ds-surface px-[13px] py-2.5 box-border">
    <div className="flex min-w-0 items-center gap-2">
      <span
        className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-ds-emerald-soft text-ds-emerald"
        aria-hidden="true"
      >
        <Glyph name="check" size={12} />
      </span>
      <span className="text-[13.5px] font-medium text-ds-ink">{text}</span>
    </div>
  </div>
)

function useAutoStart(
  ready: boolean,
  blocked: boolean,
  isLatest: boolean,
  wasBlocked: boolean,
  chatActive: boolean,
  onAutoStart?: () => void,
) {
  const seenBlockedRef = useRef(wasBlocked || blocked)
  const autoStartedRef = useRef(false)
  useEffect(() => {
    if (blocked) seenBlockedRef.current = true
  }, [blocked])
  useEffect(() => {
    if (
      ready &&
      isLatest &&
      seenBlockedRef.current &&
      !autoStartedRef.current &&
      !chatActive &&
      onAutoStart
    ) {
      autoStartedRef.current = true
      onAutoStart()
    }
  }, [ready, isLatest, chatActive, onAutoStart])
  return { seenBlockedRef, autoStartedRef }
}

function ConnectionStep({
  provider,
  connected,
  reconnect = false,
  label,
  onConfirmReconnected,
}: {
  provider: 'github' | 'convex' | 'posthog'
  connected: boolean
  reconnect?: boolean
  label?: string | null
  onConfirmReconnected?: () => void
}) {
  const { connectProvider, showToast } = useWorkspaceActions()
  const [busy, setBusy] = useState(false)
  const [pendingUrl, setPendingUrl] = useState<string | null>(null)
  const [name, defaultHeadline, defaultSubtitle] = CONN_COPY[provider]
  const headline = reconnect ? `Your ${name} authorization expired.` : defaultHeadline
  const subtitle = reconnect ? `Reconnect ${name} so we can continue building.` : defaultSubtitle

  useEffect(() => {
    if (connected) {
      setPendingUrl(null)
      setBusy(false)
    }
  }, [connected])

  const startOrReopen = async (forceFresh = false) => {
    if (busy) return
    hapticImpact('light')
    const alwaysFresh = provider === 'posthog'
    if (pendingUrl && !forceFresh && !alwaysFresh) {
      try {
        await openExternalUrl(pendingUrl)
      } catch {
        showToast(`Couldn't open ${name}`, 'error')
      }
      return
    }
    setBusy(true)
    let url: string | null = null
    try {
      const flow = await connectProvider(provider)
      url = flow?.url ?? null
      if (!url) {
        setPendingUrl(null)
        return showToast(`Couldn't start ${name} connection`, 'error')
      }
      setPendingUrl(url)
      await openExternalUrl(url)
    } catch {
      if (alwaysFresh) setPendingUrl(url)
      showToast(`Couldn't connect ${name}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  if (connected)
    return <GateDone text={label ? `${name} connected (${label})` : `${name} connected`} />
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
            BTN,
            'min-h-11 rounded-xl border-0 bg-ds-inverse px-4 text-[13px] font-medium text-ds-inverse-ink hover:opacity-90',
          )}
          disabled={busy}
          onClick={() => void startOrReopen(false)}
        >
          {busy ? (
            <DisposablInlineLoader />
          ) : (
            <Glyph name={provider === 'posthog' ? 'analytics' : provider} size={15} />
          )}
          <span>
            {busy
              ? `Opening ${name}…`
              : pendingUrl
                ? `Open ${name} link again`
                : reconnect
                  ? `Reconnect ${name}`
                  : `Connect ${name}`}
          </span>
        </button>
        {pendingUrl && reconnect && onConfirmReconnected && (
          <button
            type="button"
            className={cn(
              BTN,
              'min-h-11 rounded-xl border-0 bg-ds-coral px-4 text-[13px] font-medium text-ds-accent-ink hover:bg-ds-accent-hover',
            )}
            disabled={busy}
            onClick={() => {
              hapticImpact('light')
              onConfirmReconnected()
            }}
          >
            <span>Continue building</span>
          </button>
        )}
        {pendingUrl && (
          <button
            type="button"
            className={cn(
              BTN,
              'min-h-11 rounded-xl border border-ds-border bg-ds-surface-2 px-[13px] text-[13px] font-medium text-ds-ink hover:bg-ds-surface-3',
            )}
            disabled={busy}
            onClick={() => void startOrReopen(true)}
          >
            <span>New link</span>
          </button>
        )}
      </div>
      {pendingUrl && (
        <span className="text-[12.5px] leading-[1.4] text-ds-ink-muted" role="status">
          {reconnect && onConfirmReconnected
            ? `Finish authorizing ${name}, then tap Continue building.`
            : reconnect
              ? `Finish authorizing ${name}, then send a message to continue.`
              : `Waiting for ${name} authorization — updates automatically once finished.`}
        </span>
      )}
    </div>
  )
}

export function ChatConnectionsCard({
  isLatest = false,
  wasBlocked = false,
  reconnectProvider,
  onAutoStart,
}: {
  isLatest?: boolean
  wasBlocked?: boolean
  reconnectProvider?: ReconnectProvider
  onAutoStart?: () => void
}) {
  const { connections, connectionsLoaded } = useWorkspaceBilling()
  const { chatActive } = useWorkspaceApps()
  const [reconnected, setReconnected] = useState(false)
  useEffect(() => {
    setReconnected(false)
  }, [reconnectProvider])

  const githubNeedsReconnect = reconnectProvider === 'github' && !reconnected
  const convexNeedsReconnect = reconnectProvider === 'convex' && !reconnected
  const githubReady = Boolean(connections.github) && !githubNeedsReconnect
  const convexReady = Boolean(connections.convex) && !convexNeedsReconnect
  const allReady = connectionsLoaded && githubReady && convexReady
  const { autoStartedRef } = useAutoStart(
    allReady,
    connectionsLoaded && !allReady,
    isLatest,
    wasBlocked || Boolean(reconnectProvider),
    chatActive,
    onAutoStart,
  )

  if (!connectionsLoaded) return null
  if (allReady) {
    return (
      <GateDone
        text={
          autoStartedRef.current
            ? 'GitHub & Convex connected · Starting your build…'
            : 'GitHub & Convex connected · Your data stays in your control'
        }
      />
    )
  }
  return (
    <div className="flex flex-col gap-2.5" role="region" aria-label="Connect accounts">
      <ConnectionStep
        provider="github"
        connected={githubReady}
        reconnect={githubNeedsReconnect}
        label={connections.github?.owner}
        onConfirmReconnected={
          githubNeedsReconnect && isLatest ? () => setReconnected(true) : undefined
        }
      />
      {githubReady && (
        <ConnectionStep
          provider="convex"
          connected={convexReady}
          reconnect={convexNeedsReconnect}
          label={connections.convex?.teamSlug}
          onConfirmReconnected={
            convexNeedsReconnect && isLatest ? () => setReconnected(true) : undefined
          }
        />
      )}
    </div>
  )
}

export function ChatPostHogCard({ reconnect = false }: { reconnect?: boolean }) {
  const { connections, connectionsLoaded } = useWorkspaceBilling()
  const [reconnected, setReconnected] = useState(false)
  const baselineCapturedRef = useRef(false)
  const initialConnectedAtRef = useRef<number | null>(null)

  useEffect(() => {
    setReconnected(false)
    baselineCapturedRef.current = false
    initialConnectedAtRef.current = null
  }, [reconnect])

  useEffect(() => {
    if (!connectionsLoaded) return
    const currentConnectedAt = connections.posthog?.connectedAt ?? null
    if (!baselineCapturedRef.current) {
      baselineCapturedRef.current = true
      initialConnectedAtRef.current = currentConnectedAt
      return
    }
    if (
      reconnect &&
      currentConnectedAt !== null &&
      currentConnectedAt !== initialConnectedAtRef.current
    ) {
      setReconnected(true)
    }
  }, [connectionsLoaded, reconnect, connections.posthog?.connectedAt])

  if (!connectionsLoaded) return null
  const ph = connections.posthog
  const ready = Boolean(ph) && (!reconnect || reconnected)
  if (ready && ph) {
    return (
      <GateDone
        text={`PostHog connected (${ph.organizationName} · ${ph.region.toUpperCase()}) · Analytics provisioning automatically`}
      />
    )
  }
  return (
    <div className="flex flex-col gap-2.5" role="region" aria-label="Connect PostHog">
      <ConnectionStep
        provider="posthog"
        connected={false}
        reconnect={reconnect}
        label={ph?.organizationName}
      />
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
  const needsConnections = connectionsLoaded && (!connections.github || !connections.convex)

  useEffect(() => {
    if (IS_MOBILE || !awaitingWebCheckout || paymentComplete) return
    const sync = () => void refreshBalance()
    const interval = setInterval(sync, 4000)
    const stopTimer = setTimeout(() => setAwaitingWebCheckout(false), 120_000)
    const unsubApp = One.AppState.subscribe((s) => s === 'active' && sync())
    const onVis = () => document.visibilityState === 'visible' && sync()
    const hasDom = typeof window !== 'undefined' && typeof document !== 'undefined'
    if (hasDom) {
      window.addEventListener('focus', sync)
      document.addEventListener('visibilitychange', onVis)
    }
    return () => {
      clearInterval(interval)
      clearTimeout(stopTimer)
      unsubApp()
      if (hasDom) {
        window.removeEventListener('focus', sync)
        document.removeEventListener('visibilitychange', onVis)
      }
    }
  }, [awaitingWebCheckout, paymentComplete, refreshBalance])

  const { seenBlockedRef, autoStartedRef } = useAutoStart(
    paymentComplete && connectionsLoaded && !needsConnections,
    !paymentComplete,
    isLatest,
    !paymentComplete,
    chatActive,
    onAutoStart,
  )

  const { upgradePlans, highestPlanId, isExistingSubscriber } = useMemo(() => {
    const sorted = [...plans].sort((a, b) => a.dollars - b.dollars)
    const current = sorted.find((p) => p.id === effectivePlanId) ?? null
    return {
      upgradePlans: current ? sorted.filter((p) => p.dollars > current.dollars) : sorted,
      highestPlanId: sorted[sorted.length - 1]?.id ?? null,
      isExistingSubscriber: current !== null,
    }
  }, [effectivePlanId])

  const handleSelect = async (product: Product) => {
    if (pendingProductId || storeSession?.busy) return
    hapticImpact('medium')
    if (IS_MOBILE && !storeSession) return showToast('Sign in to subscribe or add credits', 'error')
    setPendingProductId(product.id)
    try {
      if (IS_MOBILE) {
        await storeSession!.buy(product)
      } else {
        const url = checkoutUrls[product.id] ?? (await openCheckout(product.id))
        if (!url) return showToast('Could not open checkout', 'error')
        if (platform === 'web') {
          await navigateCheckoutUrl(url)
        } else {
          setAwaitingWebCheckout(true)
          await openExternalUrl(url)
        }
      }
    } catch {
      if (!IS_MOBILE) showToast('Could not open checkout', 'error')
    } finally {
      setPendingProductId(null)
    }
  }

  if (paymentComplete) {
    const count = Math.floor(effectiveCredits).toLocaleString()
    return (
      <div className="flex flex-col gap-3">
        <GateDone
          text={`Payment complete · ${count} credits ready${autoStartedRef.current ? ' · Starting…' : ''}`}
        />
        {needsConnections && (
          <ChatConnectionsCard
            isLatest={isLatest}
            wasBlocked={seenBlockedRef.current}
            onAutoStart={onAutoStart}
          />
        )}
      </div>
    )
  }

  const busy = Boolean(pendingProductId || storeSession?.busy)
  const heading = !isExistingSubscriber
    ? 'Add credits to start building.'
    : upgradePlans.length > 0
      ? 'Out of credits. Upgrade your plan or top up to continue.'
      : 'Out of credits. Add a credit pack to continue.'

  return (
    <div className="flex flex-col gap-2.5" role="region" aria-label="Choose a plan or top up">
      <div className="wrap-anywhere text-[15px] leading-[1.6] text-ds-ink">{heading}</div>
      {storeSession?.notice && (
        <div
          className="rounded-[10px] bg-ds-surface-2 px-[11px] py-[9px] text-[12.5px] text-ds-ink-secondary"
          role="status"
        >
          {storeSession.notice}
        </div>
      )}
      <div className="flex max-w-[420px] flex-col gap-2">
        {[...upgradePlans, ...topups].map((product) => {
          const sub = isSubscription(product)
          const featured = sub
            ? upgradePlans.length > 1 && product.id === highestPlanId
            : upgradePlans.length === 0 && product.id === topups[0]?.id
          const local =
            IS_MOBILE && storeSession?.storeEnabled
              ? storeSession.offers?.[product.id]?.price
              : undefined
          const price = `${local ?? `$${product.dollars}`}${sub ? '/mo' : ''}`
          const cta = sub
            ? isExistingSubscriber
              ? `Upgrade · ${price}`
              : price
            : `Top up · ${price}`
          return (
            <button
              key={product.id}
              type="button"
              className={cn(PLAN_BTN, featured ? 'border-ds-ink' : 'border-ds-border')}
              disabled={busy}
              aria-label={`${product.name} — ${sub ? cta : `Top up ${price}`}`}
              onClick={() => void handleSelect(product)}
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-start">
                <div className="flex items-center gap-1.5">
                  {sub && <DisposablMark size={15} />}
                  <strong className="text-[14.5px] font-semibold text-ds-ink">
                    {product.name}
                  </strong>
                </div>
                <span className="text-[12.5px] tabular-nums text-ds-ink-secondary">
                  {product.credits.toLocaleString()} {sub ? 'credits / mo' : 'credits · One-time'}
                </span>
              </div>
              <span
                className={cn(
                  PILL,
                  featured || (sub && upgradePlans.length === 1)
                    ? 'bg-ds-coral text-ds-accent-ink'
                    : 'border border-ds-border bg-ds-surface-2 text-ds-ink',
                )}
              >
                {pendingProductId === product.id ? <DisposablInlineLoader /> : <span>{cta}</span>}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
