import { useState, type ReactNode } from 'react'
import { Link, useParams } from 'one'
import { useMutation, useQuery } from 'convex/react'
import { exampleProject, examples, type Example } from '../../lib/examples'
import { appRef, retryAppRef, useDeployments } from '../../hooks/useProjects'
import type { Project, Preview, Deployment, Releases } from '../../lib/projects'
import { Icon } from '../../components/Icon'
import { Deployments } from '../../components/Deployments'
import { ReleasePanel } from '../../components/Releases'

function Workspace({
  app,
  previews,
  builds,
  example,
  releases,
  notice,
  more,
}: {
  app: Project
  previews?: Preview[]
  builds?: Deployment[]
  example?: Example
  releases?: Releases
  notice?: ReactNode
  more?: ReactNode
}) {
  return (
    <div className="project stack">
      <div className="between">
        <div className="cluster grow">
          <h1>{app.name}</h1>
          {example && <span className="badge">Example</span>}
        </div>
        {example ? (
          <Link href={`/?idea=${example.id}`} aria-label="Use idea" className="primary">
            Use idea
            <Icon name="open" size={16} />
          </Link>
        ) : (
          app.provisioning?.status !== 'deleting' && (
            <Link className="primary" href={`/apps/${app._id}/chat`}>
              <Icon name="chat" />
              Open chat
            </Link>
          )
        )}
      </div>
      {notice}
      <div className="panes">
        <div className="overview stack">
          {example && <img className="art" src={example.image} alt={example.category} />}
          {example && <p className="muted">{example.prompt}</p>}
          <ReleasePanel app={app} releases={releases} version={example?.version} />
        </div>
        <div className="deployment-pane">
          {builds && previews ? (
            <Deployments app={app} previews={previews} builds={builds} example={!!example} />
          ) : (
            <p role="status">Loading deployments…</p>
          )}
          {more}
        </div>
      </div>
    </div>
  )
}

function Provisioning({ app }: { app: Project }) {
  const retry = useMutation(retryAppRef)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const status = app.provisioning?.status
  if (!status || status === 'ready') return null
  return (
    <div className="between surface padded" role="status">
      {
        {
          pending: 'Waiting to start setup…',
          running: 'Setting up your app…',
          failed: error
            ? 'Check your GitHub and Convex connections before trying again.'
            : 'App setup failed.',
          deleting: 'Removing your app…',
          deleteFailed: 'Could not remove the app.',
        }[status]
      }
      {status === 'failed' && (
        <button
          className="secondary"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            try {
              await retry({ appId: app._id })
            } catch {
              setError(true)
            } finally {
              setBusy(false)
            }
          }}
        >
          Retry setup
        </button>
      )}
    </div>
  )
}

function LiveWorkspace({ appId }: { appId: string }) {
  const app = useQuery(appRef, { appId })
  if (app === undefined) return <p role="status">Opening app…</p>
  if (!app) return <p role="alert">This app is unavailable in your workspace.</p>
  return <AppReports app={app} />
}

function AppReports({ app }: { app: Project }) {
  const { reports, branches } = useDeployments(app._id)
  const loading = reports.status === 'LoadingFirstPage' || branches.status === 'LoadingFirstPage'
  return (
    <Workspace
      app={app}
      builds={loading ? undefined : reports.results}
      previews={branches.results}
      notice={<Provisioning app={app} />}
      more={
        <div className="cluster">
          {branches.status === 'CanLoadMore' && (
            <button className="quiet" onClick={() => branches.loadMore(50)}>
              More previews
            </button>
          )}
          {reports.status === 'CanLoadMore' && (
            <button className="quiet" onClick={() => reports.loadMore(100)}>
              More deployments
            </button>
          )}
          {(branches.status === 'LoadingMore' || reports.status === 'LoadingMore') && (
            <p role="status">Loading…</p>
          )}
        </div>
      }
    />
  )
}

export default function ProjectPage() {
  const { appId } = useParams()
  const example = examples.find((item) => item.id === appId)
  return (
    <div className="scroll">
      <div className="page project-page">
        <Link className="quiet" href="/apps">
          <Icon name="back" />
          My apps
        </Link>
        {example ? (
          <Workspace key={example.id} example={example} {...exampleProject(example)} />
        ) : typeof appId === 'string' && /^[a-z0-9]{20,64}$/.test(appId) ? (
          <LiveWorkspace key={appId} appId={appId} />
        ) : (
          <p role="alert">App unavailable. Choose an app from your workspace.</p>
        )}
      </div>
    </div>
  )
}
