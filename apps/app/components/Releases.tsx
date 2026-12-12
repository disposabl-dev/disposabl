import { feedback } from '../lib/feedback'
import { useState } from 'react'
import { One } from 'one'
import { useMutation } from 'convex/react'
import { setStoreStatusRef } from '../hooks/useProjects'
import { stageName, type Project, type Releases, type Stage, type Store } from '../lib/projects'
import { Icon } from './Icon'

const stores = {
  ios: {
    name: 'App Store',
    tool: 'App Store Connect',
    url: 'https://appstoreconnect.apple.com/apps',
    test: 'TestFlight',
    group: 'an internal TestFlight group',
    id: 'bundle ID',
  },
  android: {
    name: 'Google Play',
    tool: 'Play Console',
    url: 'https://play.google.com/console/',
    test: 'internal testing',
    group: 'an internal testing list',
    id: 'package name',
  },
}

function releaseInfo(store: Store, stage: Stage, version: string) {
  const { tool, name, test, group, id } = stores[store]
  const release = 'Version ' + version
  return {
    setup: `Create the app in ${tool}, match its ${id} and add testers to ${group}.`,
    ready: `Send ${release.toLowerCase()} to ${test}. Only invited testers will have access.`,
    processing: `${tool} is preparing the build. Testers will see it when processing finishes.`,
    testing: `${release} is available through ${test}. Check feedback and finish your store listing before requesting review.`,
    review: `${name} is reviewing ${release.toLowerCase()}. You can keep working on your next update.`,
    changes: `Read the review notes in ${tool}, make the requested changes and submit again.`,
    live: `${release} is available to the public on the ${name === 'Google Play' ? 'Google Play Store' : name}.`,
  }[stage]
}

const next: Record<Stage, Stage> = {
  setup: 'ready',
  ready: 'processing',
  processing: 'testing',
  testing: 'review',
  review: 'live',
  changes: 'review',
  live: 'setup',
}

const stages = Object.keys(next) as Stage[]

function StoreDetail({
  store,
  stage,
  advance,
  version,
}: {
  store: Store
  stage?: Stage
  advance: (stage?: Stage) => void
  version?: string
}) {
  const [failed, setFailed] = useState(false)
  const [editing, setEditing] = useState(false)
  const info = stores[store]
  if (!stage || !version) {
    return (
      <div className="detail stack">
        <p className="caption">
          Check {info.tool}, then record the status here. This won’t submit a build.
        </p>
        {editing ? (
          <div className="cluster" aria-label="Choose the current store status">
            {stages.map((value) => (
              <button
                key={value}
                className="secondary"
                aria-pressed={value === stage}
                onClick={() => {
                  advance(value)
                  setEditing(false)
                }}
              >
                {stageName(value, store)}
              </button>
            ))}
            {stage && (
              <button
                className="quiet"
                onClick={() => {
                  advance()
                  setEditing(false)
                }}
              >
                Clear status
              </button>
            )}
          </div>
        ) : (
          <p>
            {
              {
                setup: releaseInfo(store, 'setup', ''),
                ready: 'Upload a signed build to ' + info.test + ' and invite your testers.',
                processing:
                  'Wait for processing to finish, then check that your testers can install the build.',
                testing:
                  'Check tester feedback and finish your store listing before submitting for review.',
                review:
                  'Check for updates from the review team. You can keep building your next version.',
                changes: releaseInfo(store, 'changes', ''),
                live: 'Check your public listing and start testing your next update when you’re ready.',
              }[stage ?? 'setup']
            }
          </p>
        )}
        <div className="cluster">
          <button className="quiet" aria-expanded={editing} onClick={() => setEditing(!editing)}>
            {editing ? 'Cancel' : 'Update status'}
          </button>
          <button
            className="secondary"
            onClick={() => {
              void One.Linking.open(info.url).catch(() => setFailed(true))
            }}
          >
            Open {info.tool}
            <Icon name="open" />
          </button>
        </div>
        {failed && <span role="alert">Could not open {info.tool}. Try again.</span>}
      </div>
    )
  }
  const steps = ['Set up', 'Test', 'Review', 'Live']
  const current = { setup: 0, ready: 1, processing: 1, testing: 1, review: 2, changes: 2, live: 3 }[
    stage
  ]
  const action = {
    setup: 'Finish setup',
    ready: 'Send to ' + info.test,
    processing: 'Finish processing',
    testing: 'Submit for review',
    review: 'Preview approval',
    changes: 'Resubmit',
    live: 'Reset example',
  }[stage]
  return (
    <div className="detail stack">
      <div className="steps">
        {steps.map((label, index) => (
          <div key={label} className={index <= current ? 'step reached' : 'step'}>
            {label}
          </div>
        ))}
      </div>
      <p aria-live="polite">{releaseInfo(store, stage, version)}</p>
      <div className="cluster">
        <button className="primary" aria-label={action} onClick={() => advance(next[stage])}>
          {action}
        </button>
        {stage === 'review' && (
          <button className="secondary" onClick={() => advance('changes')}>
            Preview feedback
          </button>
        )}
      </div>
      <span className="caption">Example only. No build is sent to {info.name}.</span>
    </div>
  )
}

export function ReleasePanel({
  app,
  releases,
  version,
}: {
  app: Project
  releases?: Releases
  version?: string
}) {
  const [selected, select] = useState<Store>()
  const [exampleStages, setExampleStages] = useState(releases)
  const states = exampleStages ?? app.manualStoreStatus
  const saveStatus = useMutation(setStoreStatusRef)
  const [saveError, setSaveError] = useState(false)
  const [saving, setSaving] = useState(false)
  async function update(store: Store, value?: Stage) {
    if (exampleStages) {
      if (value) setExampleStages({ ...exampleStages, [store]: value })
      return
    }
    if (saving) return
    setSaving(true)
    setSaveError(false)
    try {
      await saveStatus({ appId: app._id, store, stage: value ?? null })
    } catch {
      setSaveError(true)
    } finally {
      setSaving(false)
    }
  }
  const targets = (['ios', 'android'] as const).filter((key) => app.platforms?.includes(key))
  return (
    <section className="stack">
      <h2>Store releases</h2>
      {saving && <p role="status">Saving status…</p>}
      {saveError && <p role="alert">Couldn’t save this status. Try again.</p>}
      {!targets.length ? (
        <p className="muted">This project has no iOS or Android target.</p>
      ) : (
        <div className="surface rows">
          {targets.map((store) => {
            const info = stores[store]
            const stage = states?.[store]
            const open = selected === store
            const tone =
              stage === 'live' || stage === 'testing'
                ? 'good'
                : stage === 'review' || stage === 'processing'
                  ? 'busy'
                  : stage === 'changes'
                    ? 'bad'
                    : ''
            return (
              <div key={store}>
                <button
                  className="item"
                  aria-label={info.name + ', ' + (stage ? stageName(stage, store) : 'Manage')}
                  aria-expanded={open}
                  onClick={() => {
                    feedback('selection')
                    select(open ? undefined : store)
                  }}
                >
                  <span className="tile">
                    <Icon
                      name={
                        store === 'android'
                          ? 'google-play'
                          : stage === 'testing'
                            ? 'testflight'
                            : 'app-store'
                      }
                      size={24}
                    />
                  </span>
                  <span className="grow">
                    <span className="emphasis">{info.name}</span>
                    <span className="caption">
                      {store === 'ios' ? 'iOS' : 'Android'}
                      {version && stage !== 'setup'
                        ? ' · v' + version
                        : stage && !releases
                          ? ' · Manual'
                          : ''}
                    </span>
                  </span>
                  <span className={'badge ' + tone}>
                    {stage ? stageName(stage, store) : 'Manage'}
                  </span>
                  <Icon name={open ? 'down' : 'right'} size={16} />
                </button>
                {open && !saving && (
                  <StoreDetail
                    store={store}
                    stage={stage}
                    version={version}
                    advance={(value) => update(store, value)}
                  />
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
