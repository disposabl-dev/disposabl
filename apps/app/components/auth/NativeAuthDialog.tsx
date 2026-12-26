import {
  CancelAction,
  useDialogClose,
  type AuthApi,
  type EmailAuthApi,
  type EmailFlowKind,
  type Mode,
} from '@disposabl/kit/client/auth'
import {
  useExternalLegal,
  useMobileSocialAuth,
  type ProvidersConfig,
} from '@disposabl/kit/client/auth/hooks'
import type { FeedbackApi } from '@disposabl/kit/client/feedback'
import { useState } from 'react'
import { project } from '../../lib/features'
import { DisposablMark } from '../design/Brand'
import { FeedbackForm } from '../FeedbackDialog'
import { Button } from '../ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog'
import { ModalClose } from '../ui/modal-close'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '../ui/sheet'
import { AccountPanel, ConnectedAuthForm, DesktopSignInPanel } from './AuthForm'

function MobileLegalAgreement({ site }: { site?: string }) {
  const legal = useExternalLegal(site)
  return (
    <div className="flex flex-col items-center gap-1 pt-1 text-center text-xs text-muted-foreground">
      {legal.error && (
        <span role="alert" className="text-destructive">
          {legal.error}
        </span>
      )}
      <span>By continuing, you agree to our</span>
      <div className="flex items-center gap-1.5">
        <Button
          variant="link"
          size="sm"
          className="min-h-11 px-1.5 text-xs sm:h-auto sm:min-h-0 sm:px-0 sm:py-0"
          disabled={!legal.canOpen}
          onClick={legal.openPrivacy}
        >
          Privacy Policy
        </Button>
        <span>and</span>
        <Button
          variant="link"
          size="sm"
          className="min-h-11 px-1.5 text-xs sm:h-auto sm:min-h-0 sm:px-0 sm:py-0"
          disabled={!legal.canOpen}
          onClick={legal.openTerms}
        >
          Terms of Use
        </Button>
      </div>
    </div>
  )
}

function MobileAuthBody({
  api,
  loading,
  providers,
  site,
  initialFlow,
  onClearInitialFlow,
}: {
  api: EmailAuthApi
  loading: boolean
  providers?: ProvidersConfig
  site?: string
  initialFlow?: { flow: EmailFlowKind; code: string } | null
  onClearInitialFlow?: () => void
}) {
  const [mode, setMode] = useState<Mode>('sign-in')
  const social = useMobileSocialAuth(api as unknown as AuthApi, providers)

  return (
    <ConnectedAuthForm
      api={api}
      mode={mode}
      onMode={setMode}
      isNative
      initialFlow={initialFlow}
      onClearInitialFlow={onClearInitialFlow}
      waiting={loading || providers === undefined}
      unavailable={providers?.enabled === false ? 'Sign-in is unavailable.' : undefined}
      social={social}
      footer={<MobileLegalAgreement site={site} />}
    />
  )
}

export function NativeAuthDialog({
  open,
  onOpenChange,
  api,
  isMobile,
  signedIn,
  loading,
  providers,
  site,
  scheme,
  feedback,
  initialFlow,
  onClearInitialFlow,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  api: EmailAuthApi
  isMobile: boolean
  signedIn: boolean
  loading: boolean
  providers?: ProvidersConfig
  site?: string
  scheme?: 'light' | 'dark'
  feedback?: FeedbackApi
  initialFlow?: { flow: EmailFlowKind; code: string } | null
  onClearInitialFlow?: () => void
}) {
  const [reporting, setReporting] = useState(false)
  const { action, dismiss } = useDialogClose(() => {
    setReporting(false)
    onClearInitialFlow?.()
    onOpenChange(false)
  })
  const showAccount = signedIn && !loading && !initialFlow
  const title =
    reporting && feedback
      ? 'Report a bug or feedback'
      : showAccount
        ? 'Your account'
        : isMobile
          ? `Continue to ${project.name}`
          : `Sign in to ${project.name}`

  const body = open ? (
    <CancelAction.Provider value={action}>
      <div className="flex flex-col gap-4">
        <div className="flex justify-center">
          <DisposablMark size={38} />
        </div>
        {showAccount ? (
          reporting && feedback ? (
            <FeedbackForm api={feedback} onClose={() => setReporting(false)} />
          ) : (
            <AccountPanel
              api={api}
              desktop={!isMobile}
              onFeedback={!isMobile && feedback ? () => setReporting(true) : undefined}
              onSignedOut={() => onOpenChange(false)}
            />
          )
        ) : isMobile ? (
          <MobileAuthBody
            api={api}
            loading={loading}
            providers={providers}
            site={site}
            initialFlow={initialFlow}
            onClearInitialFlow={onClearInitialFlow}
          />
        ) : (
          <DesktopSignInPanel api={api} loading={loading} config={providers} />
        )}
      </div>
    </CancelAction.Provider>
  ) : null

  if (isMobile) {
    return (
      <Sheet
        open={open}
        onOpenChange={(next) => {
          if (next) onOpenChange(true)
          else dismiss()
        }}
      >
        <SheetContent
          showCloseButton={false}
          className={
            scheme === 'dark'
              ? 'mobile-dark scheme-dark'
              : scheme === 'light'
                ? 'mobile-light scheme-light'
                : ''
          }
        >
          <div className="flex items-center justify-between gap-2">
            <span className="w-11 sm:w-9" aria-hidden="true" />
            <SheetHeader className="flex-1 items-center pr-0 text-center">
              <SheetTitle>{title}</SheetTitle>
            </SheetHeader>
            <ModalClose onClose={dismiss} label="Close" />
          </div>
          {body}
        </SheetContent>
      </Sheet>
    )
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true)
        else dismiss()
      }}
      presentation="adaptive"
    >
      <DialogContent showCloseButton={false} className="ds-desktop-surface">
        <div className="flex items-center justify-between gap-2">
          <span className="w-11 sm:w-9" aria-hidden="true" />
          <DialogHeader className="flex-1 items-center pr-0 text-center">
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <ModalClose onClose={dismiss} label="Close" />
        </div>
        {body}
      </DialogContent>
    </Dialog>
  )
}
