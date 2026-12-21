import './McpConsent.web.css'
import { AccountDialog } from './auth/Dialog.web'
import { AppLogo } from './AppLogo'
import type { McpServer } from '@convex-dev/mcp'
import { useAction, useConvexAuth, useQuery } from 'convex/react'
import { Button } from 'one/ui'
import type { ApiFromModules } from 'convex/server'
import { useState, type ReactNode } from 'react'

type McpApi = ApiFromModules<{ mcp: ReturnType<McpServer['api']> }>['mcp']

export type ConsentProps = {
  api: Pick<McpApi, 'getAuthRequest' | 'authorize'>
  appName: string
  requestId: string
  signedOut: ReactNode
  account?: ReactNode
}

export function LogoLoading() {
  return (
    <div className="mcp-loading" role="status" aria-busy="true" aria-label="Loading">
      <AppLogo size={40} />
    </div>
  )
}

export function ConsentPage({ appName, children }: { appName: string; children: ReactNode }) {
  return (
    <AccountDialog label={'Connect to ' + appName}>
      <section className="mcp-consent">{children}</section>
    </AccountDialog>
  )
}

function resolveOAuthRedirectUrl(redirectUrl: string): string {
  try {
    const url = new URL(redirectUrl)
    const iss = url.searchParams.get('iss')
    if (
      iss &&
      /\.convex\.site$/i.test(new URL(iss).hostname) &&
      window.location.protocol === 'https:' &&
      !/\.convex\.site$/i.test(window.location.hostname)
    ) {
      url.searchParams.set('iss', window.location.origin)
      return url.toString()
    }
  } catch {
    // Leave non-standard redirect URLs untouched.
  }
  return redirectUrl
}

/** Render inside the app's existing Convex auth provider. */
export function McpConsent({ api, appName, requestId, signedOut, account }: ConsentProps) {
  const request = useQuery(api.getAuthRequest, { requestId })
  const authorize = useAction(api.authorize)
  const { isAuthenticated, isLoading } = useConvexAuth()
  const [submission, setSubmission] = useState<'idle' | 'pending' | 'failed'>('idle')

  async function decide(approve: boolean) {
    setSubmission('pending')
    try {
      const { redirectUrl } = await authorize({ requestId, approve })
      window.location.assign(resolveOAuthRedirectUrl(redirectUrl))
    } catch {
      setSubmission('failed')
    }
  }

  if (submission === 'pending' || request === undefined) return <LogoLoading />
  if (!request || request.status !== 'pending') {
    return (
      <>
        <h1>Link expired</h1>
        <p>Start a new connection and try again.</p>
      </>
    )
  }

  if (isLoading) return <LogoLoading />
  if (!isAuthenticated) return <>{signedOut}</>

  const client = request.clientName || 'This app'
  return (
    <>
      <h1>Connect to {appName}</h1>
      <p>
        Allow <strong><bdi>{client}</bdi></strong> to access your account.
      </p>
      {request.scopes.length > 0 && (
        <details className="mcp-scopes">
          <summary>Permissions ({request.scopes.length})</summary>
          <ul>
            {request.scopes.map(({ name, description }) => (
              <li key={name}>{description}</li>
            ))}
          </ul>
        </details>
      )}
      <div className="mcp-account">{account}</div>
      {submission === 'failed' && <p role="alert">Something went wrong. Please try again.</p>}
      <footer>
        <Button onClick={() => decide(false)}>Cancel</Button>
        <Button className="primary" onClick={() => decide(true)}>
          Allow
        </Button>
      </footer>
    </>
  )
}
