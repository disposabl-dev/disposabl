import { useEffect, useRef, useState } from 'react'
import type { PendingAttachment } from '../../lib/attachments'
import { copyText } from '../../lib/native'
import { STORE_DOWNLOADS } from '../../lib/storeDownloads'
import { SAMPLE_APPS } from '../../lib/workspaceData'
import { DemoAppCanvas, initialDemoState, type DemoState } from '../apps/DemoAppCanvas'
import { Glyph, PlatformIcon } from '../design/Icons'
import { PromptComposer } from '../shared/PromptComposer'
import { PublicHero, PublicPageShell } from './PublicPageShell'

const AGENT_START_PROMPT = 'Follow https://disposabl.dev/start'

const SHOWCASE_APPS = SAMPLE_APPS.filter(
  (a) => a.slug === 'snowglobe-3d' || a.slug === 'neon-drift',
)
const SWITCH =
  'inline-flex items-center gap-1 rounded-xl border border-ds-border bg-ds-surface-2 p-1'
const TAB =
  'min-h-8 cursor-pointer rounded-lg border-0 bg-transparent px-4 font-sans text-[13px] font-medium text-ds-ink-muted transition-[background-color,color] duration-[140ms] ease-ds aria-[pressed=true]:bg-ds-surface aria-[pressed=true]:text-ds-ink aria-[pressed=true]:shadow-ds-sm motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'

const SwitchGroup = <T extends string>(p: {
  ariaLabel: string
  className?: string
  value: T
  options: ReadonlyArray<readonly [T, string]>
  onChange: (v: T) => void
}) => (
  <div
    className={p.className ? `${SWITCH} ${p.className}` : SWITCH}
    role="group"
    aria-label={p.ariaLabel}
  >
    {p.options.map(([k, lbl]) => (
      <button
        key={k}
        type="button"
        className={TAB}
        aria-pressed={p.value === k}
        onClick={() => p.onChange(k)}
      >
        {lbl}
      </button>
    ))}
  </div>
)

export function LandingPage({
  canSignIn,
  isSignedIn = false,
  onBackToStudio,
  onSignIn,
  onSubmitPrompt,
}: {
  canSignIn: boolean
  isSignedIn?: boolean
  onBackToStudio?: () => void
  onSignIn: () => void
  onSubmitPrompt: (prompt: string, files?: PendingAttachment[]) => void
}) {
  const [slug, setSlug] = useState<'snowglobe-3d' | 'neon-drift'>('snowglobe-3d')
  const [device, setDevice] = useState<'ios' | 'web'>('ios')
  const [demoState, setDemoState] = useState<DemoState>(initialDemoState)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(
    () => () => {
      if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current)
    },
    [],
  )

  const handleCopyStartPrompt = () => {
    void copyText(AGENT_START_PROMPT)
      .catch(() => false)
      .then((ok) => {
        setCopyState(ok ? 'copied' : 'failed')
        if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current)
        copyTimerRef.current = setTimeout(() => setCopyState('idle'), ok ? 1800 : 2800)
      })
  }

  const showcaseApp =
    SHOWCASE_APPS.find((a) => a.slug === slug) ?? SHOWCASE_APPS[0] ?? SAMPLE_APPS[0]

  return (
    <PublicPageShell
      activePage="landing"
      canSignIn={canSignIn}
      isSignedIn={isSignedIn}
      onBackToStudio={onBackToStudio}
      onSignIn={onSignIn}
    >
      <PublicHero
        ariaLabel="Start building"
        title="Build native apps from one prompt"
        subtitle="Built for 3D apps, games, and agents with Astra 6.3 and Opus 5.6 — ship to iPhone, Android, Mac, and web"
      />

      <section
        className="mx-auto flex w-full max-w-[680px] flex-col gap-3"
        aria-label="Prompt composer"
      >
        <PromptComposer
          variant="landing"
          ariaLabel="Describe what you want to build"
          sendLabel="Build app from prompt"
          onEmptySubmit={() => (isSignedIn && onBackToStudio ? onBackToStudio() : onSignIn())}
          onSubmit={(text, batch) => {
            onSubmitPrompt(text, batch)
            return true
          }}
        />
        <div
          className="mt-1 flex flex-col gap-2 rounded-xl border border-ds-border bg-ds-surface-2 px-3.5 py-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-3 sm:gap-y-2 sm:py-1.5"
          aria-label="Start with a coding agent"
        >
          <div className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-2 sm:gap-y-0.5">
            <span className="text-[12.5px] leading-[1.4] text-ds-ink-muted">
              Using Claude Code, Codex, or Cursor?
            </span>
            <code className="font-mono text-[12.5px] leading-[1.4] font-medium text-ds-ink wrap-anywhere select-all">
              {AGENT_START_PROMPT}
            </code>
          </div>
          <div className="flex shrink-0 flex-row items-center gap-1.5">
            <button
              type="button"
              onClick={handleCopyStartPrompt}
              className="inline-flex min-h-11 min-w-[74px] cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-ds-border-strong bg-ds-surface px-3 font-sans text-xs font-medium text-ds-ink transition-colors duration-[140ms] ease-ds hover:bg-ds-hover motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus sm:min-h-8 sm:px-2.5"
              aria-label={
                copyState === 'copied'
                  ? 'Copied agent start prompt'
                  : copyState === 'failed'
                    ? 'Copy failed — select prompt manually'
                    : 'Copy agent start prompt'
              }
            >
              <Glyph
                name={copyState === 'copied' ? 'check' : copyState === 'failed' ? 'alert' : 'copy'}
                size={13}
              />
              <span>
                {copyState === 'copied'
                  ? 'Copied'
                  : copyState === 'failed'
                    ? 'Copy failed'
                    : 'Copy'}
              </span>
            </button>
            <a
              href="/start"
              className="inline-flex min-h-11 items-center justify-center rounded-lg px-2.5 font-sans text-xs font-medium text-ds-ink-secondary no-underline transition-colors duration-[140ms] ease-ds hover:bg-ds-hover hover:text-ds-ink motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus sm:min-h-8 sm:px-2"
            >
              Guide
            </a>
            <span className="sr-only" role="status" aria-live="polite">
              {copyState === 'copied'
                ? 'Prompt copied to clipboard'
                : copyState === 'failed'
                  ? 'Copy failed. Select the prompt text to copy manually.'
                  : ''}
            </span>
          </div>
        </div>
      </section>

      {showcaseApp ? (
        <section
          className="mx-auto flex w-full max-w-[960px] flex-col items-center gap-5"
          aria-label="Live cross-platform preview"
        >
          <div className="flex w-full flex-row flex-wrap items-center justify-between gap-3">
            <SwitchGroup
              ariaLabel="Example apps"
              value={showcaseApp.slug as 'snowglobe-3d' | 'neon-drift'}
              options={SHOWCASE_APPS.map(
                (a) => [a.slug as 'snowglobe-3d' | 'neon-drift', a.name] as const,
              )}
              onChange={setSlug}
            />
            <div className="inline-flex items-center gap-2 font-mono text-xs text-ds-ink-muted">
              <span className="h-1.5 w-1.5 rounded-full bg-ds-emerald" aria-hidden="true" />
              <span>Tap either screen — state syncs live</span>
            </div>
            <SwitchGroup
              ariaLabel="Preview device"
              className="md:hidden"
              value={device}
              options={[
                ['ios', 'iPhone'],
                ['web', 'Web'],
              ]}
              onChange={setDevice}
            />
          </div>

          <div className="flex w-full flex-col items-center gap-6 md:flex-row md:items-stretch md:justify-center">
            <div
              className="flex min-h-[400px] w-full min-w-0 flex-[1.5] flex-col overflow-hidden rounded-2xl border border-ds-border-strong bg-ds-surface shadow-ds-md data-[mobile-hidden=true]:hidden md:data-[mobile-hidden=true]:flex"
              data-mobile-hidden={device !== 'web' ? 'true' : undefined}
              aria-label={`${showcaseApp.name} on the web`}
            >
              <div className="relative flex h-9 shrink-0 items-center justify-center border-b border-ds-border bg-ds-surface-2 px-4">
                <div className="absolute left-4 inline-flex items-center gap-2" aria-hidden="true">
                  {[0, 1, 2].map((i) => (
                    <span key={i} className="h-2 w-2 rounded-full bg-ds-border-strong" />
                  ))}
                </div>
                <span className="font-mono text-xs text-ds-ink-muted">
                  {showcaseApp.slug}.disposabl.dev
                </span>
              </div>
              <DemoAppCanvas
                key={`web-${showcaseApp.slug}`}
                app={showcaseApp}
                state={demoState}
                onStateChange={setDemoState}
              />
            </div>

            <div
              className="flex min-h-[400px] w-[min(312px,100%)] shrink-0 flex-col rounded-[32px] border border-ds-border-strong bg-[light-dark(#101a32,#181a1e)] p-3 shadow-ds-md data-[mobile-hidden=true]:hidden md:data-[mobile-hidden=true]:flex"
              data-mobile-hidden={device !== 'ios' ? 'true' : undefined}
              aria-label={`${showcaseApp.name} on iPhone`}
            >
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[20px] bg-ds-screen">
                <div
                  className="mx-auto mt-2 mb-1 h-4 w-[68px] shrink-0 rounded-full bg-[light-dark(#101a32,#000000)]"
                  aria-hidden="true"
                />
                <DemoAppCanvas
                  key={`ios-${showcaseApp.slug}`}
                  app={showcaseApp}
                  compact
                  state={demoState}
                  onStateChange={setDemoState}
                />
              </div>
            </div>
          </div>

          <div
            className="flex flex-row flex-wrap items-center justify-center gap-x-5 gap-y-2 pt-2"
            aria-label="Native Disposabl apps"
          >
            <span className="text-[13px] text-ds-ink-muted">Native apps for</span>
            {STORE_DOWNLOADS.map((item) => (
              <a
                key={item.key}
                href={item.href}
                className="inline-flex min-h-10 items-center gap-2 text-sm font-medium text-ds-ink no-underline transition-opacity duration-[140ms] ease-ds hover:opacity-72 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
              >
                <PlatformIcon platform={item.key} size={16} />
                <span>{item.cta}</span>
              </a>
            ))}
          </div>
        </section>
      ) : null}
    </PublicPageShell>
  )
}
