import type { EmailAuthApi, EmailFlowKind, Mode } from '@disposabl/kit/client/auth'
import { useMobileSocialAuth, type ProvidersConfig } from '@disposabl/kit/client/auth/hooks'
import { ConnectedEmailAuthForm } from '@disposabl/kit/client/auth/ui/EmailAuthForm'
import { NativeAuthDialog as KitNativeAuthDialog } from '@disposabl/kit/client/auth/ui/NativeAuthDialog'
import { AuthOutlineButton } from '@disposabl/kit/client/auth/ui/shared'
import type { FeedbackApi } from '@disposabl/kit/client/feedback'
import { FeedbackForm } from '@disposabl/kit/client/feedback/ui'
import { DialogHeader, DialogTitle, SheetHeader, SheetTitle } from '@disposabl/kit/client/ui'
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { api as backendApi } from '../../../../packages/backend/convex/_generated/api'
import { paymentsEnabled, project } from '../../lib/features'
import { DisposablMark } from '../design/Brand'
import { ModalClose, ModalCloseSpacer } from '../ui/modal-close'
import { DELETE_ACCOUNT_DESCRIPTION } from './AccountActions'

const LazyPaymentsPanel = lazy(() => import('../payments/PaymentsPanel'))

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

function MobileAuthBody({
  api,
  loading,
  providers,
  initialFlow,
  onClearInitialFlow,
  legalFooter,
}: {
  api: EmailAuthApi
  loading: boolean
  providers?: ProvidersConfig
  initialFlow?: { flow: EmailFlowKind; code: string } | null
  onClearInitialFlow?: () => void
  legalFooter: ReactNode
}) {
  const [mode, setMode] = useState<Mode>('sign-in')
  const social = useMobileSocialAuth(api, providers)
  return (
    <ConnectedEmailAuthForm
      api={api}
      appName={project.name}
      scheme={project.scheme}
      mode={mode}
      onMode={setMode}
      isNative
      initialFlow={initialFlow}
      onClearInitialFlow={onClearInitialFlow}
      waiting={loading || providers === undefined}
      unavailable={providers?.enabled === false ? 'Sign-in is unavailable.' : undefined}
      social={social}
      footer={legalFooter}
    />
  )
}

export function NativeAuthDialog(p: DialogProps) {
  const [reporting, setReporting] = useState(false)

  useEffect(() => {
    if (!p.open || !p.signedIn) setReporting(false)
  }, [p.open, p.signedIn])

  const handleOpenChange = (next: boolean) => {
    if (!next) setReporting(false)
    p.onOpenChange(next)
  }

  return (
    <KitNativeAuthDialog
      open={p.open}
      onOpenChange={handleOpenChange}
      api={p.api}
      appName={project.name}
      logo={<DisposablMark size={38} />}
      isMobile={p.isMobile}
      signedIn={p.signedIn}
      loading={p.loading}
      providers={p.providers}
      site={p.site}
      scheme={p.scheme}
      initialFlow={p.initialFlow}
      onClearInitialFlow={p.onClearInitialFlow}
      showCloseButton={false}
      contentClassName={p.isMobile ? (p.scheme ? `mobile-${p.scheme}` : '') : 'ds-desktop-surface'}
      maskIdentity
      payments={
        paymentsEnabled ? (
          <Suspense fallback={null}>
            <LazyPaymentsPanel defaultExpanded={false} />
          </Suspense>
        ) : undefined
      }
      confirmDelete="dialog"
      deleteAccount={backendApi.users.deleteAccount}
      deleteDescription={DELETE_ACCOUNT_DESCRIPTION}
      accountFooter={
        !p.isMobile && p.feedback ? (
          <AuthOutlineButton onClick={() => setReporting(true)}>Send feedback</AuthOutlineButton>
        ) : undefined
      }
      renderHeader={({ title, dismiss, isMobile }) => {
        const Header = isMobile ? SheetHeader : DialogHeader
        const Title = isMobile ? SheetTitle : DialogTitle
        return (
          <div className="flex items-center justify-between gap-2">
            <ModalCloseSpacer />
            <Header className="flex-1 items-center pr-0 text-center">
              <Title>{reporting && p.feedback ? 'Report a bug or feedback' : title}</Title>
            </Header>
            <ModalClose onClose={dismiss} label="Close" />
          </div>
        )
      }}
      renderMobileAuth={({ loading, providers, initialFlow, onClearInitialFlow, legalFooter }) => (
        <MobileAuthBody
          api={p.api}
          loading={loading}
          providers={providers}
          initialFlow={initialFlow}
          onClearInitialFlow={onClearInitialFlow}
          legalFooter={legalFooter}
        />
      )}
      renderAccount={({ defaultPanel }) =>
        reporting && p.feedback ? (
          <FeedbackForm api={p.feedback} onClose={() => setReporting(false)} />
        ) : (
          defaultPanel
        )
      }
    />
  )
}
