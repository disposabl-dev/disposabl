import '../../components/theme.css'
import { usePageParams, useWebAuth, WebAuthOverlay } from '@disposabl/kit/client/auth/web'
import { ConsentPage } from '@disposabl/kit/client/mcp-consent'
import { useAction, useConvexAuth, useMutation, useQuery } from 'convex/react'
import { ConvexError } from 'convex/values'
import { Button } from 'one/ui'
import { useEffect, useRef, useState } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'

const storageKey = (state: string) => 'disposabl.github.' + state

function message(error: unknown) {
  return error instanceof ConvexError && typeof error.data === 'string'
    ? error.data
    : 'Couldn’t connect to GitHub. Please try again.'
}

function Installation() {
  const params = usePageParams()
  const account = useQuery(api.auth.account)
  const start = useMutation(api.connections.github.start)
  const complete = useAction(api.connections.github.complete)
  const submitted = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [owner, setOwner] = useState<string>()
  const state = params?.get('state')
  const code = params?.get('code')
  const denied = params?.has('error')
  const installationId = params?.get('installation_id') ?? state?.split('.')[0]

  useEffect(() => {
    if ((!code && !denied) || submitted.current) return
    submitted.current = true
    window.history.replaceState(window.history.state, '', window.location.pathname)
    try {
      const verifier = state && sessionStorage.getItem(storageKey(state))
      if (state) sessionStorage.removeItem(storageKey(state))
      if (!state || !verifier || !code || denied) {
        setError(
          denied ? 'GitHub authorization was cancelled.' : 'Start again in the same browser tab.',
        )
        return
      }
      complete({ code, state, verifier }).then(setOwner, (err) => setError(message(err)))
    } catch {
      setError('Allow browser storage to finish connecting to GitHub.')
    }
  }, [state, code, denied, complete])

  async function connect(installationId: string) {
    setBusy(true)
    try {
      const { url, state, verifier } = await start({ installationId })
      sessionStorage.setItem(storageKey(state), verifier)
      window.location.assign(url)
    } catch (err) {
      setError(message(err))
      setBusy(false)
    }
  }

  if (owner) {
    return (
      <p role="status">
        <strong>{owner}</strong> is connected to Disposabl. You can close this window and return to
        where you started.
      </p>
    )
  }
  if (busy || ((code || denied) && !error)) return <p role="status">Connecting to GitHub…</p>
  if (!installationId) return <p>Start from the GitHub App installation link in Disposabl.</p>
  if (!account) return <div role="status" aria-busy="true" />

  return (
    <>
      {error && <p role="alert">{error}</p>}
      <p>
        Connect your GitHub organization to <strong>{account.label}</strong> on Disposabl. Continue
        with an organization owner account.
      </p>
      <footer>
        <Button className="primary" onClick={() => connect(installationId)}>
          Continue with GitHub
        </Button>
      </footer>
    </>
  )
}

function Connect() {
  const { isAuthenticated, isLoading } = useConvexAuth()
  if (isLoading) return <div role="status" aria-busy="true" />
  if (!isAuthenticated) return <WebAuthOverlay appName="Disposabl" />
  return (
    <ConsentPage appName="GitHub">
      <Installation />
    </ConsentPage>
  )
}

export default function GitHub() {
  const connection = useWebAuth()
  const params = usePageParams()
  if (!params) return <div role="status" aria-busy="true" />
  const requested = params.get('setup_action') === 'request'
  if (connection && !requested) return <Connect />
  return (
    <ConsentPage appName="GitHub">
      <p>
        {requested
          ? 'Ask an organization owner to approve the installation and connect GitHub.'
          : 'Open this page in a browser with Disposabl sign-in enabled.'}
      </p>
    </ConsentPage>
  )
}
