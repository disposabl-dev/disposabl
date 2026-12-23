import { useAction, useConvexAuth, useQuery } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import { Head, usePathname, useRouter } from 'one'
import { useEffect, useState } from 'react'
import { authenticationEnabled, project } from '../features'
import { usePageParams, useWebAuth } from './auth/Provider.web'
import { WebAuthOverlay } from './auth/Web.web'
import type { AuthApi } from './auth/client'
import { AccountDialog } from './auth/Dialog.web'
import { ConsentPage, LogoLoading, McpConsent, type ConsentProps } from './McpConsent.web'

const pageTitles: Record<string, string> = {
  '/connect': 'Connect an agent',
  '/download': 'Download build',
}

function Account({ api }: { api: AuthApi }) {
  const account = useQuery(api.account)
  return account ? (
    <p>
      Signed in as <strong>{account.label}</strong>
    </p>
  ) : null
}

type GetFile = FunctionReference<'action', 'public', { fileId: string; appId?: string }, string>

function Download({ getFile, fileId, appId }: { getFile: GetFile; fileId: string; appId?: string }) {
  const resolve = useAction(getFile)
  const { isAuthenticated, isLoading } = useConvexAuth()
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  useEffect(() => {
    if (!isAuthenticated) return
    let active = true
    resolve({ fileId, ...(appId ? { appId } : {}) }).then(
      (url) => {
        if (!active) return
        setState('ready')
        window.location.replace(url)
      },
      () => {
        if (active) setState('failed')
      },
    )
    return () => {
      active = false
    }
  }, [appId, fileId, isAuthenticated, resolve])
  if (!isLoading && !isAuthenticated) return <WebAuthOverlay appName={project.name} />
  return (
    <AccountDialog label="Download build">
      {state === 'loading' ? (
        <LogoLoading />
      ) : (
        <p role="status">
          {state === 'failed' &&
            'Build unavailable. Sign in as the app owner or an invited member and try again.'}
          {state === 'ready' && (
            <>
              Download started.{' '}
              <a
                href={`/download?file=${encodeURIComponent(fileId)}${appId ? `&app=${encodeURIComponent(appId)}` : ''}`}
              >
                Try again
              </a>
            </>
          )}
        </p>
      )}
    </AccountDialog>
  )
}

function Login({ requestId }: { requestId: string }) {
  const router = useRouter()
  useEffect(() => {
    const redirectTo = `/connect?request=${encodeURIComponent(requestId)}`
    router.replace(`/login?redirectTo=${encodeURIComponent(redirectTo)}`)
  }, [router, requestId])
  return null
}

function Connect({ api }: { api: ConsentProps['api'] }) {
  const requestId = usePageParams()?.get('request')
  const connection = useWebAuth()
  return (
    <ConsentPage appName={project.name}>
      {requestId === undefined ? (
        <LogoLoading />
      ) : !requestId ? (
        <>
          <h1>No request found</h1>
          <p>Start a connection from your app to continue.</p>
        </>
      ) : !connection ? (
        <p role="status">Open this link in your browser to continue.</p>
      ) : (
        <McpConsent
          key={requestId}
          api={api}
          appName={project.name}
          requestId={requestId}
          account={<Account api={connection.api} />}
          signedOut={<Login requestId={requestId} />}
        />
      )}
    </ConsentPage>
  )
}

export function WebAccountPage({
  mcp,
  getFile,
}: {
  mcp: ConsentProps['api']
  getFile: GetFile
}) {
  const path = usePathname()
  const params = usePageParams()
  const connection = useWebAuth()
  const title = pageTitles[path]
  if (!authenticationEnabled) return null
  if (path === '/download') {
    const fileId = params?.get('file')
    const appId = params?.get('app') ?? undefined
    return (
      <>
        <Head>
          <title>{`${pageTitles['/download']} · ${project.name}`}</title>
        </Head>
        {!params ? (
          <AccountDialog label="Download build">
            <LogoLoading />
          </AccountDialog>
        ) : !connection || !fileId ? (
          <AccountDialog label="Download build">
            <p role="status">Download unavailable.</p>
          </AccountDialog>
        ) : (
          <Download key={`${fileId}:${appId ?? ''}`} getFile={getFile} fileId={fileId} appId={appId} />
        )}
      </>
    )
  }
  const redirect = params?.get('redirectTo')
  const returnTo =
    redirect && /^\/(?:connect\?request=[A-Za-z0-9_-]+|share\/[A-Za-z0-9_-]+)$/.test(redirect)
      ? redirect
      : undefined
  return (
    <>
      <Head>
        <title>{title ? `${title} · ${project.name}` : project.name}</title>
      </Head>
      {path === '/connect' ? (
        <Connect api={mcp} />
      ) : (
        <WebAuthOverlay key={path} appName={project.name} returnTo={returnTo} />
      )}
    </>
  )
}
