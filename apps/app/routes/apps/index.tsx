import { useState } from 'react'
import { Link, useRouter } from 'one'
import { useMutation } from 'convex/react'
import { createAppRef, useApps } from '../../hooks/useProjects'
import { defaultPlatforms, type Platform } from '../../lib/projects'
import { Icon } from '../../components/Icon'
import { PlatformChoices, PlatformIcons } from '../../components/Platforms'
import { Examples } from '../../components/Examples'

function CreateApp({ cancel }: { cancel: () => void }) {
  const router = useRouter()
  const create = useMutation(createAppRef)
  const [name, setName] = useState('')
  const [targets, setTargets] = useState<Platform[]>(defaultPlatforms)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  async function submit() {
    if (pending) return
    const value = name.trim()
    if ([...value].length < 3 || [...value].length > 100 || !/[\p{L}\p{N}]/u.test(value)) {
      setError('Use 3 to 100 characters, including a letter or number.')
      return
    }
    setPending(true)
    setError('')
    try {
      const id = await create({ name: value, platforms: targets })
      await router.push(`/apps/${id}`)
    } catch {
      setError('Could not create the app. Check your GitHub and Convex connections and try again.')
      setPending(false)
    }
  }
  return (
    <section className="surface padded stack">
      <label htmlFor="app-name" className="emphasis">
        App name
      </label>
      <input
        className="field"
        id="app-name"
        placeholder="My first game"
        value={name}
        disabled={pending}
        onChange={(event) => setName(event.currentTarget.value)}
      />
      <div className="between">
        <span className="muted">Platforms</span>
        <PlatformChoices selected={targets} onChange={setTargets} disabled={pending} />
      </div>
      <p className="muted">
        This creates a private GitHub repository and a Convex project in your connected accounts.
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="cluster">
        <button className="primary" disabled={pending} onClick={() => void submit()}>
          {pending ? 'Creating…' : 'Create app'}
        </button>
        <button className="quiet" disabled={pending} onClick={cancel}>
          Cancel
        </button>
      </div>
    </section>
  )
}

function CloudApps() {
  const { results, status, loadMore } = useApps()
  const [creating, setCreating] = useState(false)
  return (
    <>
      <div className="between">
        <h1>My apps</h1>
        {!creating && (
          <button className="primary" onClick={() => setCreating(true)}>
            <Icon name="plus" />
            Create app
          </button>
        )}
      </div>
      {creating && <CreateApp cancel={() => setCreating(false)} />}
      {status === 'LoadingFirstPage' && <p role="status">Loading your apps…</p>}
      {status === 'Exhausted' && results.length === 0 && !creating && (
        <p className="muted">Create your first app or explore an example below.</p>
      )}
      {results.length > 0 && (
        <div className="surface rows">
          {results.map((app) => (
            <Link className="item" key={app._id} href={`/apps/${app._id}`}>
              <span className="tile">{app.name.slice(0, 1)}</span>
              <span className="grow">
                <span className="emphasis">{app.name}</span>
                <PlatformIcons selected={app.platforms ?? ['web']} />
              </span>
              {app.provisioning && app.provisioning.status !== 'ready' && (
                <span className="caption">
                  {
                    {
                      pending: 'Queued',
                      running: 'Setting up',
                      failed: 'Setup failed',
                      deleting: 'Removing',
                      deleteFailed: 'Removal failed',
                    }[app.provisioning.status]
                  }
                </span>
              )}
              <Icon name="right" />
            </Link>
          ))}
        </div>
      )}
      {(status === 'CanLoadMore' || status === 'LoadingMore') && (
        <button
          className="secondary"
          disabled={status === 'LoadingMore'}
          onClick={() => loadMore(24)}
        >
          More apps
        </button>
      )}
      <Link className="chat-link surface" href="/chats" aria-label="View chats">
        <Icon name="chat" />
        <span className="grow">
          <span className="emphasis">Chats</span>
          <span className="caption">Start or continue a conversation outside your apps.</span>
        </span>
        <Icon name="right" />
      </Link>
    </>
  )
}

export default function Apps() {
  return (
    <div className="scroll">
      <div className="page">
        <div className="stack">
          <CloudApps />
        </div>
        <Examples />
      </div>
    </div>
  )
}
