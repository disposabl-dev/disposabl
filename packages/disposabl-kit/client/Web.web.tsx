import { useAction, useConvexAuth, useQuery } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import { Head, Slot, usePathname, useRouter } from 'one'
import { useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { authenticationEnabled, project } from '../features'
import {
  WebAuthMenu,
  WebAuthOverlay,
  WebAuthProvider,
  useWebAuth,
  usePageParams,
} from './auth/Web.web'
import type { AuthApi } from './auth/client'
import { AccountDialog } from './auth/Dialog.web'
import { PrivacyPolicy, TermsOfUse } from './legal/Legal.web'
import { ConsentPage, McpConsent, type ConsentProps } from './McpConsent.web'

const pageTitles: Record<string, string> = {
  '/connect': 'Connect an agent',
  '/download': 'Download build',
  '/legal/privacy': 'Privacy Policy',
  '/legal/terms-of-use': 'Terms of Use',
}

export function WebLayout({ auth }: { auth: AuthApi }) {
  const title = pageTitles[usePathname()]
  return (
    <>
      <Head>
        <title>{title ? title + ' · ' + project.name : project.name}</title>
        <link rel="icon" href="/app-icon.png" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="referrer" content="no-referrer" />
      </Head>
      <WebAuthProvider api={auth}>
        <Slot />
      </WebAuthProvider>
    </>
  )
}

function Account({ api }: { api: AuthApi }) {
  const account = useQuery(api.account)
  return account ? (
    <p>
      Signed in as <strong>{account.label}</strong>
    </p>
  ) : null
}

type GetFile = FunctionReference<'action', 'public', { fileId: string }, string>

function Download({ getFile, fileId }: { getFile: GetFile; fileId: string }) {
  const resolve = useAction(getFile)
  const { isAuthenticated, isLoading } = useConvexAuth()
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  useEffect(() => {
    if (!isAuthenticated) return
    let active = true
    resolve({ fileId }).then(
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
  }, [fileId, isAuthenticated, resolve])
  if (!isLoading && !isAuthenticated) return <WebAuthOverlay appName={project.name} />
  return (
    <AccountDialog label="Download build">
      <p role="status">
        {state === 'failed' && 'Build unavailable. Check that you signed in as the app owner.'}
        {state === 'loading' && 'Preparing your download…'}
        {state === 'ready' && (
          <>
            Your download should start automatically.{' '}
            <a href={`/download?file=${encodeURIComponent(fileId)}`}>Try again</a>
          </>
        )}
      </p>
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
        <div role="status" aria-busy="true" />
      ) : !requestId ? (
        <>
          <h1>No connection request</h1>
          <p>Start a connection from your MCP client to review its access here.</p>
        </>
      ) : !connection ? (
        <p role="status">A connection requires authentication in a top-level browser window.</p>
      ) : (
        <McpConsent
          key={requestId}
          api={api}
          requestId={requestId}
          account={<Account api={connection.api} />}
          signedOut={<Login requestId={requestId} />}
        />
      )}
    </ConsentPage>
  )
}

// One queues links during startup. Also preserve the form selection
// if the static page is visible before React has attached its handlers.
const earlyChoice = `
  (() => {
    let choice
    const remember = event => {
      const next = event.target?.closest?.('button[data-choice]')?.dataset.choice
      if (next) choice = next
    }
    document.addEventListener('click', remember)
    document.addEventListener('starter-ready', () => {
      document.removeEventListener('click', remember)
      if (choice) {
        document.querySelector('button[data-choice="' + CSS.escape(choice) + '"]')?.click()
      }
    }, { once: true })
  })()
`

export function WebPage({
  home: Home,
  mcp,
  getFile,
}: {
  home: ComponentType<{ actions?: ReactNode }>
  mcp: ConsentProps['api']
  getFile: GetFile
}) {
  const path = usePathname()
  const params = usePageParams()
  const redirect = params?.get('redirectTo')
  const connection = useWebAuth()
  useEffect(() => {
    document.dispatchEvent(new Event('starter-ready'))
  }, [])

  if (path === '/legal/privacy') return <PrivacyPolicy />
  if (path === '/legal/terms-of-use') return <TermsOfUse />
  if (!authenticationEnabled) return <Home />
  if (path === '/download') {
    const fileId = params?.get('file')
    if (!params) return null
    if (!connection || !fileId) return <p role="status">Download unavailable.</p>
    return <Download key={fileId} getFile={getFile} fileId={fileId} />
  }

  // Only return to a local consent request with an opaque, URL-safe MCP request ID.
  const returnTo =
    redirect && /^\/connect\?request=[A-Za-z0-9_-]+$/.test(redirect) ? redirect : undefined
  return (
    <>
      {path !== '/' && path !== '/connect' && <script>{earlyChoice}</script>}
      <Home actions={<WebAuthMenu />} />
      {path === '/connect' ? (
        <Connect api={mcp} />
      ) : path !== '/' ? (
        <WebAuthOverlay key={path} appName={project.name} returnTo={returnTo} />
      ) : null}
    </>
  )
}
