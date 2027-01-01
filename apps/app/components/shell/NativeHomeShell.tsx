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
import { One, usePathname, useSearchParams } from 'one'
import { SafeArea } from 'one/ui'
import { useEffect, useState, type ReactNode } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import { app, paymentsEnabled } from '../../lib/features'
import { readStorage, writeStorage } from '../../lib/native'
import { NativeAuthDialog } from '../auth/NativeAuthDialog'
import { DisposablMark } from '../design/Brand'
import { DisposablPaymentsProvider } from '../payments/PaymentsPanel'
import { MobilePlansSheet, MobileSettingsSheet } from '../settings/MobileSettingsSheet'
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
  userLabel?: string
  onOpenLogin?: () => void
}) {
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [plansOpen, setPlansOpen] = useState(false)
  useEffect(() => {
    if (p.signedIn) setSettingsOpen(false)
  }, [p.signedIn])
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
        userLabel={p.userLabel}
        scheme={p.scheme}
      />
      <MobileSettingsSheet
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        api={p.api}
        feedback={p.feedback}
        site={p.site}
        signedIn={p.signedIn}
        haptics={p.haptics}
        onHapticsChange={p.onHapticsChange}
        onOpenLogin={p.onOpenLogin}
        onOpenPlans={paymentsEnabled ? () => setPlansOpen(true) : undefined}
      />
      <MobilePlansSheet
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
  const searchParams = useSearchParams({ global: true })
  const devPreviewQuery = useQuery(api.canvas.devPreviewEnabled, {})
  const buildDevPreview = process.env.ONE_PUBLIC_DEV_CANVAS_PREVIEW === '1'
  const demoParam = searchParams.get('demo') === '1' || searchParams.get('demo') === 'true'
  const isStudioTabPath =
    pathname === '/apps' ||
    pathname.startsWith('/apps/') ||
    pathname === '/guides' ||
    pathname.startsWith('/guides/')
  const wantsDevStudio = !signedIn && (demoParam || isStudioTabPath)
  const devPreview =
    devPreviewQuery === false ? false : buildDevPreview || devPreviewQuery === true
  const devPreviewPending = wantsDevStudio && !buildDevPreview && devPreviewQuery === undefined
  const devDemoStudio = wantsDevStudio && devPreview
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
      (loading || devPreviewPending) && !open && !closingForAuth ? (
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
        userLabel={account?.label}
        onOpenLogin={openLogin}
      />
    )
    return (
      <>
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
    (loading || devPreviewPending) && !open ? (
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
      userLabel={account?.label}
      onOpenLogin={() => setOpen(true)}
      onOpenSettings={() => setOpen(true)}
    />
  )
  return (
    <>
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
  const [haptics, setHaptics] = useHapticsPref()
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  if (isMobilePlatform)
    return (
      <MobileShellChrome
        scheme={scheme.value}
        haptics={haptics}
        onHapticsChange={setHaptics}
        feedback={feedback}
      />
    )
  return (
    <>
      <NativeTabsLayoutShell onOpenSettings={feedback ? () => setFeedbackOpen(true) : undefined} />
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
