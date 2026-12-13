import { usePageParams, useWebAuth, WebAuthOverlay } from '@disposabl/kit/client/auth/web'
import { ConsentPage } from '@disposabl/kit/client/mcp-consent'
import { useAction, useConvexAuth, useQuery } from 'convex/react'
import { ConvexError } from 'convex/values'
import { useState, type FormEvent } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import '../components/theme.css'
import '../components/connections.css'

type Provider = 'github' | 'convex'

function ConnectionForm({ provider }: { provider: Provider }) {
  const account = useQuery(api.auth.account)
  const start = useAction(api.connections.start)
  const complete = useAction(api.connections.complete)
  const installationUrl = useAction(api.connections.installationUrl)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [connected, setConnected] = useState(false)
  const github = provider === 'github'
  const name = github ? 'GitHub' : 'Convex'

  async function install() {
    setBusy(true)
    try {
      window.location.assign(await installationUrl({}))
    } catch {
      setError('Could not open the GitHub App installation. Try again.')
      setBusy(false)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const token = String(data.get('token') ?? '').trim()
    const owner = String(data.get('owner') ?? '').trim()
    form.reset()
    setBusy(true)
    setError('')
    try {
      const state = await start({ provider })
      await complete({
        state,
        account: github ? { provider: 'github', owner, token } : { provider: 'convex', token },
      })
      setConnected(true)
    } catch (cause) {
      setError(
        cause instanceof ConvexError && typeof cause.data === 'string'
          ? cause.data
          : 'Connection failed. Check your credentials and try again.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <ConsentPage appName={name}>
      {account && (
        <p>
          Signed in as <strong>{account.label}</strong>
        </p>
      )}
      {connected ? (
        <p role="status">{name} connected. You can return to your agent and retry app creation.</p>
      ) : (
        <form className="provider-form" onSubmit={submit}>
          {github ? (
            <>
              <p>
                <button type="button" disabled={busy} onClick={install}>
                  Install the GitHub App
                </button>{' '}
                for your organization. Return here with a{' '}
                <a
                  href="https://github.com/settings/tokens/new?scopes=read%3Aorg"
                  target="_blank"
                  rel="noreferrer"
                >
                  read:org token
                </a>{' '}
                to verify ownership. We discard the token after verification.
              </p>
              <label>
                GitHub organization
                <input name="owner" required autoCapitalize="none" />
              </label>
            </>
          ) : (
            <p>
              Open your team settings in the{' '}
              <a href="https://dashboard.convex.dev/" target="_blank" rel="noreferrer">
                Convex dashboard
              </a>{' '}
              and create a team access token. We store it encrypted to provision projects and deploy
              keys.
            </p>
          )}
          <label>
            {github ? 'GitHub token' : 'Convex team token'}
            <input name="token" type="password" autoComplete="off" required />
          </label>
          <p>Enter the token here only. Keep it out of agent chats.</p>
          {error && <p role="alert">{error}</p>}
          <footer>
            <button type="submit" className="primary" disabled={busy}>
              {busy ? 'Connecting…' : 'Connect ' + name}
            </button>
          </footer>
        </form>
      )}
    </ConsentPage>
  )
}

function SignedInConnection({ provider }: { provider: Provider }) {
  const { isAuthenticated, isLoading } = useConvexAuth()
  if (isLoading) return <div role="status" aria-busy="true" />
  if (!isAuthenticated) return <WebAuthOverlay appName="Disposabl" />
  return <ConnectionForm key={provider} provider={provider} />
}

export default function Connections() {
  const provider = usePageParams()?.get('provider')
  const connection = useWebAuth()
  if (provider === undefined) return <div role="status" aria-busy="true" />
  if (connection && (provider === 'github' || provider === 'convex')) {
    return <SignedInConnection provider={provider} />
  }
  return (
    <ConsentPage appName="Disposabl">
      <p>Open the GitHub or Convex connection link in your browser.</p>
    </ConsentPage>
  )
}
