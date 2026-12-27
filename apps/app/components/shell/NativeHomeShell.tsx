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
import { One } from 'one'
import { SafeArea } from 'one/ui'
import { useEffect, useState } from 'react'
import { paymentsEnabled, project } from '../../lib/features'
import { NativeAuthDialog } from '../auth/NativeAuthDialog'
import { DisposablMark } from '../design/Brand'
import { FeedbackDialog } from '@disposabl/kit/client/feedback/ui'
import { DisposablPaymentsProvider } from '../payments/PaymentsPanel'
import { MobilePlansSheet, MobileSettingsSheet } from '../settings/MobileSettingsSheet'
import { DesktopWelcome } from '../welcome/DesktopWelcome'
import { Welcome } from '../welcome/Welcome'
import { NativeTabsLayoutShell } from './WorkspaceShell'

function useHapticsPreference() {
  const [value, setValue] = useState(() => {
    try {
      return (One.Storage.getItem('haptics') ?? 'on') === 'on'
    } catch {
      return true
    }
  })

  return [
    value,
    (next: boolean) => {
      try {
        One.Storage.setItem('haptics', next ? 'on' : 'off')
      } catch {
        // Ignore storage write when simulator omits OneSDK storage.
      }
      setValue(next)
    },
  ] as const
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
  const [haptics, setHaptics] = useHapticsPreference()
  const [open, setOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [plansOpen, setPlansOpen] = useState(false)
  const [pendingFlow, setPendingFlow] = useState<{ flow: EmailFlowKind; code: string } | null>(null)
  const [mobileSignedIn, setMobileSignedIn] = useState(signedIn)
  const [closingForAuth, setClosingForAuth] = useState(false)

  useEffect(() => {
    if (!isMobilePlatform) return
    const handleUrl = (url: string | null) => {
      if (!url) return
      const parsed = parseMobileAuthDeepLink(url, project.scheme)
      if (!parsed) return
      setPendingFlow(parsed)
      setOpen(true)
    }
    try {
      void One.Linking?.initialURL?.()
        .then(handleUrl)
        .catch(() => {})
      return One.Linking?.subscribe?.((url) => handleUrl(url))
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
      // Keep the workspace mounted across transient auth refreshes/reconnects;
      // only return to Welcome once auth finishes resolving signed out.
      if (loading) return
      setClosingForAuth(false)
      setMobileSignedIn(false)
      return
    }
    if (open) {
      // Dismiss the native iOS/Android auth sheet before swapping Welcome -> Tabs
      // so the native runtime never retires root layers while a native modal sheet is presented.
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

  useEffect(() => {
    if (mobileSignedIn) {
      setSettingsOpen(false)
    }
  }, [mobileSignedIn])

  if (!enabled) {
    return <OfflineNativeHomeShell feedback={feedback} />
  }

  const openLogin = () => {
    if (!loading && !closingForAuth) setOpen(true)
  }

  if (isMobilePlatform) {
    const authLoading = loading && !open && !closingForAuth
    const mobileBody = !mobileSignedIn ? (
      authLoading ? (
        <SafeArea.View
          className={`mobile-${scheme.value} scheme-${scheme.value} flex flex-1 items-center justify-center bg-background text-foreground`}
        >
          <DisposablMark size={40} />
        </SafeArea.View>
      ) : (
        <Welcome onContinue={openLogin} paused={open} haptics={haptics} />
      )
    ) : (
      <div
        aria-hidden={open}
        className={`mobile-${scheme.value} scheme-${scheme.value} flex flex-1 flex-col overflow-hidden bg-background text-foreground`}
      >
        <NativeTabsLayoutShell
          onOpenSettings={() => {
            if (haptics) One.Haptics.selection()
            setSettingsOpen(true)
          }}
          onOpenLogin={openLogin}
          onOpenPlans={
            paymentsEnabled
              ? () => {
                  if (haptics) One.Haptics.selection()
                  setPlansOpen(true)
                }
              : undefined
          }
          signedIn={mobileSignedIn}
          userLabel={account?.label}
          scheme={scheme.value}
        />
        <MobileSettingsSheet
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          api={emailApi}
          feedback={feedback}
          site={site}
          signedIn={mobileSignedIn}
          haptics={haptics}
          onHapticsChange={setHaptics}
          onOpenLogin={openLogin}
          onOpenPlans={paymentsEnabled ? () => setPlansOpen(true) : undefined}
        />
        <MobilePlansSheet
          open={plansOpen}
          onOpenChange={setPlansOpen}
          signedIn={mobileSignedIn}
          site={site}
          onOpenLogin={openLogin}
        />
      </div>
    )

    const wrappedMobile =
      paymentsEnabled && mobileSignedIn ? (
        <DisposablPaymentsProvider enabled>{mobileBody}</DisposablPaymentsProvider>
      ) : (
        mobileBody
      )

    return (
      <>
        {wrappedMobile}
        {open ? (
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
        ) : null}
      </>
    )
  }

  const desktopContent = !signedIn ? (
    <DesktopWelcome onContinue={() => setOpen(true)} paused={open} />
  ) : (
    <NativeTabsLayoutShell
      signedIn={signedIn}
      userLabel={account?.label}
      onOpenLogin={() => setOpen(true)}
      onOpenSettings={() => setOpen(true)}
    />
  )

  const wrappedDesktop =
    paymentsEnabled && signedIn ? (
      <DisposablPaymentsProvider enabled>{desktopContent}</DisposablPaymentsProvider>
    ) : (
      desktopContent
    )

  return (
    <>
      {wrappedDesktop}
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
  const [haptics, setHaptics] = useHapticsPreference()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [plansOpen, setPlansOpen] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)

  if (isMobilePlatform) {
    return (
      <div
        className={`mobile-${scheme.value} scheme-${scheme.value} flex flex-1 flex-col overflow-hidden bg-background text-foreground`}
      >
        <NativeTabsLayoutShell
          onOpenSettings={() => {
            if (haptics) One.Haptics.selection()
            setSettingsOpen(true)
          }}
          onOpenPlans={
            paymentsEnabled
              ? () => {
                  if (haptics) One.Haptics.selection()
                  setPlansOpen(true)
                }
              : undefined
          }
          scheme={scheme.value}
        />
        <MobileSettingsSheet
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          feedback={feedback}
          haptics={haptics}
          onHapticsChange={setHaptics}
          onOpenPlans={paymentsEnabled ? () => setPlansOpen(true) : undefined}
        />
        <MobilePlansSheet open={plansOpen} onOpenChange={setPlansOpen} />
      </div>
    )
  }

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
