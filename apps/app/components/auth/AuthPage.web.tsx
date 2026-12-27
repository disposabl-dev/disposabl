import type { BaseAuthApi, EmailAuthApi, EmailFlowKind, Mode } from '@disposabl/kit/client/auth'
import { AuthAlert } from '@disposabl/kit/client/auth/ui/AccountActions'
import {
  AuthPage as KitAuthPage,
  sanitizeReturnTo as kitSanitizeReturnTo,
  type SignInSectionRenderProps,
} from '@disposabl/kit/client/auth/ui/AuthPage'
import { ConnectedEmailAuthForm, EmailFlowView } from '@disposabl/kit/client/auth/ui/EmailAuthForm'
import { LoadingBox } from '@disposabl/kit/client/auth/ui/shared'
import { useWebSocialAuth } from '@disposabl/kit/client/auth/web'
import { useAction, useConvexAuth } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import { lazy, Suspense, useEffect, useState } from 'react'
import { api as backendApi } from '../../../../packages/backend/convex/_generated/api'
import { authenticationEnabled, paymentsEnabled, project } from '../../lib/features'
import { settingsErrorMessage } from '../../lib/settingsData'
import { DisposablMark } from '../design/Brand'
import { DELETE_ACCOUNT_DESCRIPTION } from './AccountActions'

const LazyPaymentsPanel = lazy(() => import('../payments/PaymentsPanel'))

export type GetFileAction = FunctionReference<
  'action',
  'public',
  { fileId: string; appId?: string },
  string
>

const EXTRA_RETURN_TO_PATTERNS = [/^\/apps\/[A-Za-z0-9_-]+$/] as const
const EMAIL_FLOWS: Record<string, EmailFlowKind> = {
  '/validate-email': 'validate-email',
  '/reset-password': 'reset-password',
  '/confirm-email-change': 'confirm-email-change',
}

export const sanitizeReturnTo = (raw: string | null | undefined) =>
  kitSanitizeReturnTo(raw, EXTRA_RETURN_TO_PATTERNS)

function WebSignInSection({ api, mode, onMode, waiting }: SignInSectionRenderProps) {
  const social = useWebSocialAuth(api)
  return (
    <ConnectedEmailAuthForm
      api={api as unknown as EmailAuthApi}
      appName={project.name}
      scheme={project.scheme}
      mode={mode}
      onMode={onMode}
      waiting={waiting || social.waiting}
      unavailable={social.unavailable}
      social={social.social}
    />
  )
}

function DownloadSection({
  api,
  getFile,
  fileId,
  appId,
}: {
  api: BaseAuthApi
  getFile: GetFileAction
  fileId: string
  appId?: string
}) {
  const resolve = useAction(getFile)
  const { isAuthenticated, isLoading } = useConvexAuth()
  const [mode, setMode] = useState<Mode>('sign-in')
  const [state, setState] = useState<'loading' | 'ready' | 'auth_required' | 'failed'>('loading')

  useEffect(() => {
    if (isLoading) return
    if (!isAuthenticated && !appId) return setState('auth_required')
    let active = true
    setState('loading')
    resolve({ fileId, ...(appId && { appId }) }).then(
      (url) => {
        if (active) {
          setState('ready')
          window.location.replace(url)
        }
      },
      (err: unknown) => {
        if (!active) return
        setState(
          !isAuthenticated && /sign in/i.test(settingsErrorMessage(err, ''))
            ? 'auth_required'
            : 'failed',
        )
      },
    )
    return () => {
      active = false
    }
  }, [appId, fileId, isAuthenticated, isLoading, resolve])

  if (state === 'auth_required' && !isLoading && !isAuthenticated) {
    return (
      <div className="flex flex-col gap-4">
        <p className="m-0 text-center text-sm leading-relaxed text-muted-foreground">
          Sign in to download this build.
        </p>
        <WebSignInSection api={api} mode={mode} onMode={setMode} />
      </div>
    )
  }
  if (state === 'loading') return <LoadingBox label="Preparing download" />
  if (state === 'failed') {
    return <AuthAlert>Build unavailable. Check your access or try again.</AuthAlert>
  }
  const retryHref = `/download?file=${encodeURIComponent(fileId)}${appId ? `&app=${encodeURIComponent(appId)}` : ''}`
  return (
    <p role="status" className="m-0 text-center text-sm text-muted-foreground">
      Download started.{' '}
      <a href={retryHref} className="font-medium text-foreground underline underline-offset-2">
        Try again
      </a>
    </p>
  )
}

export function AuthPage({ returnTo, getFile }: { returnTo?: string; getFile?: GetFileAction }) {
  if (!authenticationEnabled) return null
  return (
    <div className="ds-desktop-surface">
      <KitAuthPage
        appName={project.name}
        logo={<DisposablMark size={38} />}
        enabled={authenticationEnabled}
        returnTo={returnTo}
        returnToStorageKey="disposabl.auth.returnTo.v1"
        extraReturnToPatterns={EXTRA_RETURN_TO_PATTERNS}
        emailFlows={EMAIL_FLOWS}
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
        renderSignInSection={(props) => <WebSignInSection {...props} />}
        renderEmailFlow={({ flow, api, emailCode, onComplete, onRequestNewLink, onBack }) => (
          <EmailFlowView
            appName={project.name}
            scheme={project.scheme}
            flow={flow}
            api={api as unknown as EmailAuthApi}
            emailCode={emailCode}
            onComplete={onComplete}
            onRequestNewLink={onRequestNewLink}
            onBack={onBack}
          />
        )}
        renderExtraRoute={({ path, params, api }) => {
          if (path !== '/download') return null
          const fileId = params?.get('file')
          const downloadAppId = params?.get('app') ?? undefined
          return {
            title: 'Download build',
            showLegalFooter: false,
            body: !params ? (
              <LoadingBox label="Loading" />
            ) : !api || !getFile || !fileId ? (
              <p role="status" className="m-0 text-center text-sm text-muted-foreground">
                Download unavailable.
              </p>
            ) : (
              <DownloadSection
                key={`${fileId}-${downloadAppId ?? ''}`}
                api={api}
                getFile={getFile}
                fileId={fileId}
                appId={downloadAppId}
              />
            ),
          }
        }}
      />
    </div>
  )
}
