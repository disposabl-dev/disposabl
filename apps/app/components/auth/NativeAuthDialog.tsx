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
import { FeedbackForm } from '@disposabl/kit/client/feedback/ui'
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@disposabl/kit/client/ui'
import { useState } from 'react'
import { project } from '../../lib/features'
import { DisposablMark } from '../design/Brand'
import { ModalClose, ModalCloseSpacer } from '../ui/modal-close'
import { AccountPanel, ConnectedAuthForm, DesktopSignInPanel } from './AuthForm'

type DialogProps = {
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
}

function MobileAuthBody(
  p: Pick<
    DialogProps,
    'api' | 'loading' | 'providers' | 'site' | 'initialFlow' | 'onClearInitialFlow'
  >,
) {
  const [mode, setMode] = useState<Mode>('sign-in')
  const social = useMobileSocialAuth(p.api as unknown as AuthApi, p.providers)
  const legal = useExternalLegal(p.site)
  return (
    <ConnectedAuthForm
      api={p.api}
      mode={mode}
      onMode={setMode}
      isNative
      initialFlow={p.initialFlow}
      onClearInitialFlow={p.onClearInitialFlow}
      waiting={p.loading || p.providers === undefined}
      unavailable={p.providers?.enabled === false ? 'Sign-in is unavailable.' : undefined}
      social={social}
      footer={
        <div className="flex flex-col items-center gap-1 pt-1 text-center text-xs text-muted-foreground">
          {legal.error && (
            <span role="alert" className="text-destructive">
              {legal.error}
            </span>
          )}
          <span>By continuing, you agree to our</span>
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            <Button
              variant="link"
              size="sm"
              className="min-h-11 px-1.5 text-xs"
              disabled={!legal.canOpen}
              onClick={legal.openPrivacy}
            >
              Privacy Policy
            </Button>
            <span>and</span>
            <Button
              variant="link"
              size="sm"
              className="min-h-11 px-1.5 text-xs"
              disabled={!legal.canOpen}
              onClick={legal.openTerms}
            >
              Terms of Use
            </Button>
          </div>
        </div>
      }
    />
  )
}

export function NativeAuthDialog(p: DialogProps) {
  const [reporting, setReporting] = useState(false)
  const { action, dismiss } = useDialogClose(() => {
    setReporting(false)
    p.onClearInitialFlow?.()
    p.onOpenChange(false)
  })
  const showAccount = p.signedIn && !p.loading && !p.initialFlow
  const title =
    reporting && p.feedback
      ? 'Report a bug or feedback'
      : showAccount
        ? 'Your account'
        : `${p.isMobile ? 'Continue' : 'Sign in'} to ${project.name}`
  const onToggle = (next: boolean) => (next ? p.onOpenChange(true) : dismiss())

  const body = p.open ? (
    <CancelAction.Provider value={action}>
      <div className="flex flex-col gap-4">
        <div className="flex justify-center">
          <DisposablMark size={38} />
        </div>
        {showAccount ? (
          reporting && p.feedback ? (
            <FeedbackForm api={p.feedback} onClose={() => setReporting(false)} />
          ) : (
            <AccountPanel
              api={p.api}
              desktop={!p.isMobile}
              onFeedback={!p.isMobile && p.feedback ? () => setReporting(true) : undefined}
              onSignedOut={() => p.onOpenChange(false)}
            />
          )
        ) : p.isMobile ? (
          <MobileAuthBody {...p} />
        ) : (
          <DesktopSignInPanel api={p.api} loading={p.loading} config={p.providers} />
        )}
      </div>
    </CancelAction.Provider>
  ) : null

  const Header = p.isMobile ? SheetHeader : DialogHeader
  const Title = p.isMobile ? SheetTitle : DialogTitle
  const chrome = (
    <>
      <div className="flex items-center justify-between gap-2">
        <ModalCloseSpacer />
        <Header className="flex-1 items-center pr-0 text-center">
          <Title>{title}</Title>
        </Header>
        <ModalClose onClose={dismiss} label="Close" />
      </div>
      {body}
    </>
  )

  return p.isMobile ? (
    <Sheet open={p.open} onOpenChange={onToggle}>
      <SheetContent
        showCloseButton={false}
        className={p.scheme ? `mobile-${p.scheme} scheme-${p.scheme}` : ''}
      >
        {chrome}
      </SheetContent>
    </Sheet>
  ) : (
    <Dialog open={p.open} onOpenChange={onToggle} presentation="adaptive">
      <DialogContent showCloseButton={false} className="ds-desktop-surface">
        {chrome}
      </DialogContent>
    </Dialog>
  )
}
