import './McpConsent.web.css'
import { AccountDialog } from './auth/Dialog.web'
import type { McpServer } from '@convex-dev/mcp'
import { useAction, useConvexAuth, useQuery } from 'convex/react'
import type { ApiFromModules } from 'convex/server'
import { useState, type ReactNode } from 'react'

type McpApi = ApiFromModules<{ mcp: ReturnType<McpServer['api']> }>['mcp']

export type ConsentProps = {
  api: Pick<McpApi, 'getAuthRequest' | 'authorize'>
  requestId: string
  signedOut: ReactNode
  account?: ReactNode
}

export function ConsentPage({ appName, children }: { appName: string; children: ReactNode }) {
  return (
    <AccountDialog label={'Connect to ' + appName}>
      <section className="mcp-consent">
        <header>Connect to {appName}</header>
        {children}
      </section>
    </AccountDialog>
  )
}

/** Render inside the app's existing Convex auth provider. */
export function McpConsent({ api, requestId, signedOut, account }: ConsentProps) {
  const request = useQuery(api.getAuthRequest, { requestId })
  const authorize = useAction(api.authorize)
  const { isAuthenticated, isLoading } = useConvexAuth()
  const [decision, setDecision] = useState<boolean | null>(null)
  const [failed, setFailed] = useState(false)

  async function decide(approve: boolean) {
    setDecision(approve)
    setFailed(false)
    try {
      const { redirectUrl } = await authorize({ requestId, approve })
      window.location.assign(redirectUrl)
    } catch {
      setFailed(true)
      setDecision(null)
    }
  }

  if (decision !== null) return <div role="status" aria-busy="true" />
  if (request === undefined) return <div role="status" aria-busy="true" />
  if (!request || request.status !== 'pending') {
    return (
      <>
        <h1>Request unavailable</h1>
        <p>This request expired or was already used. Start a new connection from your client.</p>
      </>
    )
  }

  if (isLoading) return <div role="status" aria-busy="true" />
  if (!isAuthenticated) return <>{signedOut}</>

  const redirect = new URL(request.redirectUri)
  return (
    <>
      <h1>
        Allow <bdi>{request.clientName || 'this client'}</bdi> to connect?
      </h1>
      <p>
        Only continue if you started this request and trust the client. You’ll return to{' '}
        <strong>
          <bdi>{redirect.origin === 'null' ? redirect.protocol : redirect.origin}</bdi>
        </strong>
        .
      </p>
      <h2>Requested access</h2>
      <ul>
        {request.scopes.map(({ name, description }) => (
          <li key={name}>{description}</li>
        ))}
      </ul>
      {account}
      {failed && <p role="alert">Couldn’t save your choice. Please try again.</p>}
      <footer>
        <button type="button" onClick={() => decide(false)}>
          Deny
        </button>
        <button type="button" className="primary" onClick={() => decide(true)}>
          Allow access
        </button>
      </footer>
    </>
  )
}
