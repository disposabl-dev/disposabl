import {
  parseMobileAuthDeepLink,
  type AuthApi,
  type EmailAuthApi,
  type EmailFlowKind,
} from '@disposabl/kit/client/auth'
import { useAppScheme } from '@disposabl/kit/client/auth/hooks'
import {
  isMobilePlatform,
  useNativeAuthApi,
  useNativeAuthState,
} from '@disposabl/kit/client/auth/native'
import type { FeedbackApi } from '@disposabl/kit/client/feedback'
import { FeedbackDialog } from '@disposabl/kit/client/feedback/ui'
import { useQuery } from 'convex/react'
import { One, usePathname, useRouter, useSearchParams } from 'one'
import { SafeArea } from 'one/ui'
import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import { app, paymentsEnabled } from '../../lib/features'
import { readStorage, writeStorage } from '../../lib/native'
import { NativeAuthDialog } from '../auth/NativeAuthDialog'
import { DisposablMark } from '../design/Brand'
import { DisposablPaymentsProvider } from '../payments/PaymentsPanel'
import { PlansDialog } from './PlansDialog'
import { MobileSettingsSheet } from '../settings/MobileSettingsSheet'
import { DesktopWelcome } from '../welcome/DesktopWelcome'
import { Welcome } from '../welcome/Welcome'
import { NativeTabsLayoutShell } from './WorkspaceShell'

function useHapticsPref() {
  const [value, setValue] = useState(() => (readStorage('haptics') ?? 'on') === 'on')
  return [
    value,
    (next: boolean) => {
      writeStorage('haptics', next ? 'on' : 'off')
      setValue(next)
    },
  ] as const
}

const wrapPayments = (enabled: boolean, children: ReactNode) =>
  enabled ? <DisposablPaymentsProvider enabled>{children}</DisposablPaymentsProvider> : children

class DevPreviewQueryBoundary extends Component<
  { onError: () => void; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch() {
    this.props.onError()
  }
  render() {
    return this.state.failed ? null : this.props.children
  }
}

function DevPreviewProbe({ onResult }: { onResult: (allowed: boolean) => void }) {
  const allowed = useQuery(api.canvas.devPreviewEnabled, {})
  useEffect(() => {
    if (typeof allowed === 'boolean') onResult(allowed)
  }, [allowed, onResult])
  return null
}

function MobileShellChrome(p: {
  scheme: 'light' | 'dark'
  haptics: boolean
  onHapticsChange: (next: boolean) => void
  ariaHidden?: boolean
  api?: EmailAuthApi
  feedback?: FeedbackApi
  site?: string
  signedIn?: boolean
  demoMode?: boolean
  settingsRequested?: boolean
  onClearSettingsParam?: () => void
  userLabel?: string
  onOpenLogin?: () => void
  onKeepDemoChat?: () => void
}) {
  const [settingsOpen, setSettingsOpen] = useState(() => Boolean(p.settingsRequested))
  const [plansOpen, setPlansOpen] = useState(false)
  const prevSettingsRequestedRef = useRef(Boolean(p.settingsRequested))
  useEffect(() => {
    const next = Boolean(p.settingsRequested)
    if (next !== prevSettingsRequestedRef.current) {
      prevSettingsRequestedRef.current = next
      setSettingsOpen(next)
    }
  }, [p.settingsRequested])
  const prevSignedInRef = useRef(Boolean(p.signedIn))
  useEffect(() => {
    const next = Boolean(p.signedIn)
    const transitioned = !prevSignedInRef.current && next
    prevSignedInRef.current = next
    if (transitioned && !p.settingsRequested) setSettingsOpen(false)
  }, [p.signedIn, p.settingsRequested])
  const trigger = (fn: () => void) => () => {
    if (p.haptics) One.Haptics.selection()
    fn()
  }

  return (
    <div
      aria-hidden={p.ariaHidden}
      className={`mobile-${p.scheme} scheme-${p.scheme} flex flex-1 flex-col overflow-hidden bg-background text-foreground`}
    >
      <NativeTabsLayoutShell
        onOpenSettings={trigger(() => setSettingsOpen(true))}
        onOpenLogin={p.onOpenLogin}
        onOpenPlans={paymentsEnabled ? trigger(() => setPlansOpen(true)) : undefined}
        signedIn={p.signedIn}
        demoMode={p.demoMode}
        onKeepDemoChat={p.onKeepDemoChat}
        userLabel={p.userLabel}
        scheme={p.scheme}
      />
      <MobileSettingsSheet
        open={settingsOpen}
        onOpenChange={(next) => {
          setSettingsOpen(next)
          if (!next && p.settingsRequested) p.onClearSettingsParam?.()
        }}
        api={p.api}
        feedback={p.feedback}
        site={p.site}
        signedIn={p.signedIn}
        haptics={p.haptics}
        onHapticsChange={p.onHapticsChange}
        onOpenLogin={p.onOpenLogin}
        onOpenPlans={paymentsEnabled ? () => setPlansOpen(true) : undefined}
      />
      <PlansDialog
        open={plansOpen}
        onOpenChange={setPlansOpen}
        signedIn={p.signedIn}
        site={p.site}
        onOpenLogin={p.onOpenLogin}
      />
    </div>
  )
}

function ConnectedNativeHomeShell({
  authApi,
  feedback,
}: {
  authApi: AuthApi
  feedback?: FeedbackApi
}) {
  const emailApi = authApi as unknown as EmailAuthApi
  const {
    isAuthenticated: signedIn,
    isLoading: loading,
    providers,
    account,
    site,
    enabled,
  } = useNativeAuthState(authApi)
  const scheme = useAppScheme()
  const pathname = usePathname()
  const router = useRouter()
  const searchParams = useSearchParams({ global: true })
  const buildDevPreview = process.env.ONE_PUBLIC_DEV_CANVAS_PREVIEW === '1'
  const [backendDevPreview, setBackendDevPreview] = useState<boolean | null>(null)
  const [demoChatTab, setDemoChatTab] = useState(false)
  useEffect(() => {
    if (signedIn || pathname !== '/') setDemoChatTab(false)
  }, [pathname, signedIn])
  const demoParam = searchParams.get('demo') === '1' || searchParams.get('demo') === 'true'
  const settingsParam =
    searchParams.get('settings') === '1' || searchParams.get('settings') === 'true'
  const isStudioTabPath =
    pathname === '/apps' ||
    pathname.startsWith('/apps/') ||
    pathname === '/guides' ||
    pathname.startsWith('/guides/')
  const wantsDevStudio =
    !signedIn && (demoParam || settingsParam || isStudioTabPath || demoChatTab)
  const shouldProbeDevPreview = buildDevPreview && wantsDevStudio
  const devDemoStudio = shouldProbeDevPreview && backendDevPreview !== false
  const handleDevPreviewError = useCallback(() => setBackendDevPreview(false), [])
  const handleKeepDemoChat = useCallback(() => setDemoChatTab(true), [])
  const handleClearSettingsParam = useCallback(() => {
    if (devDemoStudio) setDemoChatTab(true)
    router.replace(devDemoStudio ? { pathname: '/', params: { demo: '1' } } : '/')
  }, [devDemoStudio, router])
  const devProbeNode = shouldProbeDevPreview ? (
    <DevPreviewQueryBoundary onError={handleDevPreviewError}>
      <DevPreviewProbe onResult={setBackendDevPreview} />
    </DevPreviewQueryBoundary>
  ) : null
  const [haptics, setHaptics] = useHapticsPref()
  const [open, setOpen] = useState(false)
  const [pendingFlow, setPendingFlow] = useState<{ flow: EmailFlowKind; code: string } | null>(null)
  const [mobileSignedIn, setMobileSignedIn] = useState(signedIn)
  const [closingForAuth, setClosingForAuth] = useState(false)

  useEffect(() => {
    if (!isMobilePlatform) return
    const handleUrl = (url: string | null) => {
      const parsed = url ? parseMobileAuthDeepLink(url, app.scheme) : null
      if (!parsed) return
      setPendingFlow(parsed)
      setOpen(true)
    }
    try {
      void One.Linking?.initialURL?.()
        .then(handleUrl)
        .catch(() => {})
      return One.Linking?.subscribe?.(handleUrl)
    } catch {
      return undefined
    }
  }, [])

  useEffect(() => {
    if (!isMobilePlatform) {
      if (signedIn) setOpen(false)
      return
    }
    if (!signedIn) {
      if (loading) return
      setClosingForAuth(false)
      setMobileSignedIn(false)
      return
    }
    if (open) {
      setClosingForAuth(true)
      setPendingFlow(null)
      setOpen(false)
      return
    }
    if (closingForAuth) {
      const timer = setTimeout(() => {
        setClosingForAuth(false)
        setMobileSignedIn(true)
      }, 220)
      return () => clearTimeout(timer)
    }
    setMobileSignedIn(true)
  }, [signedIn, loading, open, closingForAuth])

  if (!enabled) return <OfflineNativeHomeShell feedback={feedback} />
  const openLogin = () => !loading && !closingForAuth && setOpen(true)

  if (isMobilePlatform) {
    const showMobileStudio = mobileSignedIn || devDemoStudio
    const mobileBody = !showMobileStudio ? (
      loading && !open && !closingForAuth ? (
        <SafeArea.View
          className={`mobile-${scheme.value} scheme-${scheme.value} flex flex-1 items-center justify-center bg-background text-foreground`}
        >
          <DisposablMark size={40} />
        </SafeArea.View>
      ) : (
        <Welcome onContinue={openLogin} paused={open} haptics={haptics} />
      )
    ) : (
      <MobileShellChrome
        scheme={scheme.value}
        haptics={haptics}
        onHapticsChange={setHaptics}
        ariaHidden={open}
        api={emailApi}
        feedback={feedback}
        site={site}
        signedIn={mobileSignedIn}
        demoMode={devDemoStudio}
        settingsRequested={settingsParam}
        onClearSettingsParam={handleClearSettingsParam}
        onKeepDemoChat={devDemoStudio ? handleKeepDemoChat : undefined}
        userLabel={account?.label}
        onOpenLogin={openLogin}
      />
    )
    return (
      <>
        {devProbeNode}
        {wrapPayments(paymentsEnabled && mobileSignedIn, mobileBody)}
        {open && (
          <NativeAuthDialog
            open
            onOpenChange={setOpen}
            api={emailApi}
            isMobile
            signedIn={signedIn && mobileSignedIn}
            loading={loading}
            providers={providers}
            site={site}
            scheme={scheme.value}
            initialFlow={pendingFlow}
            onClearInitialFlow={() => setPendingFlow(null)}
          />
        )}
      </>
    )
  }

  const showDesktopStudio = signedIn || devDemoStudio
  const desktopBody = !showDesktopStudio ? (
    loading && !open ? (
      <div
        className={`ds-desktop-surface mobile-${scheme.value} scheme-${scheme.value} flex h-dvh w-full flex-1 items-center justify-center bg-background text-foreground`}
        role="status"
        aria-label="Loading Disposabl"
      >
        <DisposablMark size={40} />
      </div>
    ) : (
      <DesktopWelcome onContinue={() => setOpen(true)} paused={open} />
    )
  ) : (
    <NativeTabsLayoutShell
      signedIn={signedIn}
      demoMode={devDemoStudio}
      settingsRequested={settingsParam}
      onKeepDemoChat={devDemoStudio ? handleKeepDemoChat : undefined}
      userLabel={account?.label}
      onOpenLogin={() => setOpen(true)}
      onOpenSettings={() => setOpen(true)}
    />
  )
  return (
    <>
      {devProbeNode}
      {wrapPayments(paymentsEnabled && signedIn, desktopBody)}
      <NativeAuthDialog
        open={open}
        onOpenChange={setOpen}
        api={emailApi}
        isMobile={false}
        signedIn={signedIn}
        loading={loading}
        providers={providers}
        site={site}
        feedback={feedback}
      />
    </>
  )
}

function OfflineNativeHomeShell({ feedback }: { feedback?: FeedbackApi }) {
  const scheme = useAppScheme()
  const router = useRouter()
  const searchParams = useSearchParams({ global: true })
  const settingsParam =
    searchParams.get('settings') === '1' || searchParams.get('settings') === 'true'
  const clearSettingsParam = useCallback(() => router.replace('/'), [router])
  const [haptics, setHaptics] = useHapticsPref()
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  if (isMobilePlatform)
    return (
      <MobileShellChrome
        scheme={scheme.value}
        haptics={haptics}
        onHapticsChange={setHaptics}
        settingsRequested={settingsParam}
        onClearSettingsParam={clearSettingsParam}
        feedback={feedback}
      />
    )
  return (
    <>
      <NativeTabsLayoutShell
        settingsRequested={settingsParam}
        onOpenSettings={feedback ? () => setFeedbackOpen(true) : undefined}
      />
      {feedback && (
        <FeedbackDialog api={feedback} open={feedbackOpen} onOpenChange={setFeedbackOpen} />
      )}
    </>
  )
}

export function NativeHomeShell({ feedback }: { feedback?: FeedbackApi }) {
  const authApi = useNativeAuthApi()
  return authApi ? (
    <ConnectedNativeHomeShell authApi={authApi} feedback={feedback} />
  ) : (
    <OfflineNativeHomeShell feedback={feedback} />
  )
}
