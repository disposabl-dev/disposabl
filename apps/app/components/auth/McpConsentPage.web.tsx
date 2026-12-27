import type { EmailAuthApi } from '@disposabl/kit/client/auth'
import { usePageParams, useWebAuth } from '@disposabl/kit/client/auth/web'
import { useMcpConsent, type McpConsentApi } from '@disposabl/kit/client/mcp-consent'
import { useQuery } from 'convex/react'
import { Link, useRouter } from 'one'
import { useEffect, useState } from 'react'
import { project } from '../../lib/features'
import { DisposablMark } from '../design/Brand'
import { Badge } from '../ui/badge'
import { Button, buttonVariants } from '../ui/button'
import { Card } from '../ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible'
import { Separator } from '../ui/separator'
import { Spinner } from '../ui/spinner'

function SignedInBadge({ api }: { api: EmailAuthApi }) {
  const account = useQuery(api.account)
  if (!account) return null
  return (
    <div className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
      <span>Signed in as</span>
      <Badge variant="secondary">{account.label}</Badge>
    </div>
  )
}

function RedirectToLogin({ requestId }: { requestId: string }) {
  const router = useRouter()
  useEffect(() => {
    const redirectTo = `/connect?request=${encodeURIComponent(requestId)}`
    router.replace(`/login?redirectTo=${encodeURIComponent(redirectTo)}`)
  }, [router, requestId])
  return (
    <div className="flex justify-center py-6" role="status" aria-busy="true">
      <Spinner aria-label="Redirecting to sign in" />
    </div>
  )
}

function ConsentCardBody({
  api,
  authApi,
  requestId,
}: {
  api: McpConsentApi
  authApi: EmailAuthApi
  requestId: string
}) {
  const consent = useMcpConsent({ api, requestId })
  const [scopesOpen, setScopesOpen] = useState(false)

  if (consent.status === 'loading' || consent.status === 'submitting') {
    return (
      <div className="flex justify-center py-8" role="status" aria-busy="true">
        <Spinner aria-label="Loading connection request" />
      </div>
    )
  }

  if (consent.status === 'complete') {
    return (
      <p role="status" className="m-0 text-center text-sm text-muted-foreground">
        Return to your agent to continue.
      </p>
    )
  }

  if (consent.status === 'expired') {
    return (
      <div className="flex flex-col items-center gap-2 text-center">
        <h1 className="m-0 text-xl font-semibold tracking-tight text-card-foreground">
          Link expired
        </h1>
        <p className="m-0 text-sm text-muted-foreground">
          Start a new connection from your client and try again.
        </p>
      </div>
    )
  }

  if (consent.status === 'signed-out') {
    return <RedirectToLogin requestId={requestId} />
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col items-center gap-2 text-center">
        <h1 className="m-0 text-xl font-semibold tracking-tight text-card-foreground">
          Connect to {project.name}
        </h1>
        <p className="m-0 text-sm leading-relaxed text-muted-foreground">
          Allow{' '}
          <strong className="font-semibold text-foreground">
            <bdi>{consent.clientName}</bdi>
          </strong>{' '}
          (unverified client) to access your account.
        </p>
      </div>

      <SignedInBadge api={authApi} />

      {consent.userCode && (
        <div className="rounded-xl bg-muted/60 px-4 py-3 text-center">
          <p className="m-0 mb-1 text-xs text-muted-foreground">
            Only approve if your agent shows this code.
          </p>
          <strong className="block font-mono text-xl font-semibold tracking-[0.18em] text-foreground tabular-nums">
            {consent.userCode}
          </strong>
        </div>
      )}

      {consent.scopes.length > 0 && (
        <div className="rounded-lg border border-border bg-muted/40 px-3.5 py-2.5">
          <Collapsible open={scopesOpen} onOpenChange={setScopesOpen}>
            <CollapsibleTrigger className="flex w-full items-center justify-between border-0 bg-transparent p-0 text-xs font-medium text-foreground">
              <span>Permissions ({consent.scopes.length})</span>
              <span className="text-muted-foreground">{scopesOpen ? 'Hide' : 'Show'}</span>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="pt-2.5">
                <Separator className="mb-2.5" />
                <ul className="m-0 list-disc space-y-1 pl-4 text-xs text-muted-foreground">
                  {consent.scopes.map((scope, index) => (
                    <li key={index}>{scope}</li>
                  ))}
                </ul>
              </div>
            </CollapsibleContent>
          </Collapsible>
        </div>
      )}

      {consent.error && (
        <p
          role="alert"
          className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {consent.error}
        </p>
      )}

      <div className="flex gap-2.5 pt-1">
        <Button variant="outline" size="lg" className="flex-1" onClick={() => void consent.deny()}>
          Cancel
        </Button>
        <Button size="lg" className="flex-1" onClick={() => void consent.approve(consent.userCode)}>
          {consent.userCode ? 'Code matches · Allow' : 'Allow'}
        </Button>
      </div>
    </div>
  )
}

export function McpConsentPage({ api }: { api: McpConsentApi }) {
  const requestId = usePageParams()?.get('request')
  const connection = useWebAuth()
  const emailApi = connection?.api as unknown as EmailAuthApi | undefined

  return (
    <main className="ds-desktop-surface flex min-h-dvh flex-col bg-background px-4 py-6 text-foreground">
      <div className="mx-auto flex w-full max-w-4xl items-center">
        <Link href="/" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
          ← Back to {project.name}
        </Link>
      </div>

      <div className="flex flex-1 items-center justify-center py-8">
        <Card className="w-full max-w-[420px] gap-5 p-6 shadow-sm sm:p-7">
          <div className="flex justify-center">
            <DisposablMark size={38} />
          </div>

          {requestId === undefined ? (
            <div className="flex justify-center py-8" role="status" aria-busy="true">
              <Spinner aria-label="Loading" />
            </div>
          ) : !requestId ? (
            <div className="flex flex-col items-center gap-2 text-center">
              <h1 className="m-0 text-xl font-semibold tracking-tight text-card-foreground">
                No request found
              </h1>
              <p className="m-0 text-sm text-muted-foreground">
                Start a connection from your app or agent to continue.
              </p>
            </div>
          ) : !emailApi ? (
            <p role="status" className="m-0 text-center text-sm text-muted-foreground">
              Open this link in your browser to continue.
            </p>
          ) : (
            <ConsentCardBody key={requestId} api={api} authApi={emailApi} requestId={requestId} />
          )}
        </Card>
      </div>
    </main>
  )
}
