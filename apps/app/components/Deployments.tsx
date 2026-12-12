import { feedback } from '../lib/feedback'
import { useState } from 'react'
import { One } from 'one'
import { Spinner } from 'one/ui'
import {
  buildStatus,
  deploymentsFor,
  platformNames,
  platforms,
  webLink,
  type Deployment,
  type Platform,
  type Preview,
  type Project,
} from '../lib/projects'
import { Icon } from './Icon'

function BuildDetails({ row, example, app }: { row: Deployment; example: boolean; app: Project }) {
  const [message, setMessage] = useState('')
  const url = row.status === 'success' ? webLink(row.url) : undefined
  const failed = row.status === 'error' || row.status === 'failed'
  const activity =
    failed && app.githubOwner && app.githubRepoName
      ? 'https://github.com/' +
        encodeURIComponent(app.githubOwner) +
        '/' +
        encodeURIComponent(app.githubRepoName) +
        '/actions'
      : undefined
  const label = row.platform === 'web' ? 'Open site' : 'Open build'
  return (
    <div className="detail stack" role="region" aria-label="Build details">
      <p>
        {failed
          ? example
            ? 'Android signing failed. Check the signing key in the build settings and run the build again.'
            : 'This build failed. Check the build log for the first error before trying again.'
          : row.status === 'building'
            ? 'Your changes are being packaged. You can keep working while the build finishes.'
            : example
              ? 'This example build is ready to test.'
              : url
                ? 'This build is ready to open.'
                : 'Build complete. No download link was reported.'}
      </p>
      <div className="cluster caption">
        <span>
          {row.type === 'ota'
            ? 'Over-the-air update'
            : row.type === 'native'
              ? 'Native build'
              : 'Deployment'}
        </span>
        {row.commitSha && <span>· {row.commitSha.slice(0, 7)}</span>}
        {!!row.updatedAt && <span>· {new Date(row.updatedAt).toLocaleString()}</span>}
      </div>
      {(url || activity) && (
        <div className="cluster">
          <button
            className="primary"
            onClick={() => {
              void One.Linking.open((url ?? activity)!).catch(() =>
                setMessage('Could not open the link.'),
              )
            }}
          >
            {url ? label : 'View build logs'}
            <Icon name="open" />
          </button>
          {url && (
            <button
              className="secondary"
              onClick={async () => {
                try {
                  setMessage(
                    (await One.Clipboard.setString(url)) ? 'Link copied' : 'Could not copy link.',
                  )
                } catch {
                  setMessage('Could not copy link.')
                }
              }}
            >
              <Icon name="copy" />
              Copy link
            </button>
          )}
          {message && (
            <span role="status" className="caption">
              {message}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

export function Deployments({
  app,
  previews,
  builds,
  example,
}: {
  app: Project
  previews: Preview[]
  builds: Deployment[]
  example: boolean
}) {
  const [selection, setSelection] = useState<string>()
  const [selected, setSelected] = useState('')
  const active = previews.filter((p) => p.status !== 'archived')
  const preview =
    selection === 'production' ? undefined : (active.find((p) => p._id === selection) ?? active[0])
  const rows = deploymentsFor(builds, preview)
  const production = builds.some((row) => row.environment === 'production')
  const choices = active.length + Number(production)
  return (
    <section className="stack">
      <div className="between">
        <h2>{preview ? 'Preview' : production ? 'Production' : 'Deployments'}</h2>
        {preview && choices === 1 && (
          <span className="caption grow branch">
            {preview.previewSlug}
            {preview.prNumber && ' · #' + preview.prNumber}
          </span>
        )}
      </div>
      {choices > 1 && (
        <div className="cluster">
          {active.map((p) => (
            <button
              key={p._id}
              className="secondary branch"
              aria-pressed={p._id === preview?._id}
              onClick={() => {
                feedback('selection')
                setSelection(p._id)
              }}
            >
              {p.previewSlug}
              {p.prNumber && ' · #' + p.prNumber}
            </button>
          ))}
          {production && (
            <button
              className="secondary"
              aria-pressed={!preview}
              onClick={() => {
                feedback('selection')
                setSelection('production')
              }}
            >
              Production
            </button>
          )}
        </div>
      )}
      {preview?.status === 'pending' && (
        <p role="status" className="muted">
          Preparing the preview…
        </p>
      )}
      {rows.length ? (
        <div className="surface rows">
          {rows.map((row) => {
            const platform = row.platform as Platform
            const name = platformNames[platform] ?? row.platform
            const { tone, label } = buildStatus(row)
            const open = selected === row._id
            return (
              <div key={row._id}>
                <button
                  className="item"
                  aria-label={name + ', ' + label}
                  aria-expanded={open}
                  onClick={() => {
                    feedback('selection')
                    setSelected(open ? '' : row._id)
                  }}
                >
                  <span className="tile">
                    <Icon name={platforms.includes(platform) ? platform : 'layers'} size={22} />
                  </span>
                  <span className="grow emphasis">{name}</span>
                  <span className={'badge ' + tone}>
                    {tone === 'busy' ? (
                      <Spinner aria-label="In progress" />
                    ) : (
                      <span className="dot" />
                    )}
                    {label}
                  </span>
                  <Icon name={open ? 'down' : 'right'} size={16} />
                </button>
                {open && <BuildDetails key={row.updatedAt} row={row} app={app} example={example} />}
              </div>
            )
          })}
        </div>
      ) : (
        <p className="muted">
          {preview
            ? 'Waiting for the first build report.'
            : 'No builds yet. The first deployment will appear here.'}
        </p>
      )}
    </section>
  )
}
