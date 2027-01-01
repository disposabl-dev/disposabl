import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { KC_PROSE_CLASS, useCopyFeedback } from '@disposabl/kit/client/content/Topbar'
import { docsMarkdownComponents } from '@disposabl/kit/client/docs/components'
import { SeoHead } from '@disposabl/kit/client/seo'
import { buildBreadcrumbLd, buildWebPageLd, toAbsoluteUrl } from '@disposabl/kit/client/seo/schema'
import { findRepoRoot } from '@disposabl/kit/scripts/docs-build'
import { stripLeadingH1 } from '@disposabl/kit/scripts/markdown-utils'
import { useLoader, watchFile } from 'one'
import { renderMarkdown } from 'one/markdown'
import { useEffect, useId, useRef, useState } from 'react'
import { Glyph } from '../components/design/Icons'
import {
  PUB_ACCENT_CTA_CLASS,
  PUB_SECONDARY_CTA_CLASS,
  PublicHero,
  PublicPageShell,
} from '../components/home/PublicPageShell'
import { app, features } from '../lib/features'

const BASE_PROMPT = 'Follow https://disposabl.dev/start'
const START_DESCRIPTION =
  'Paste one line into Claude Code, Codex, Cursor, Antigravity, or Gemini CLI to scaffold, sign in, provision, and build a cross-platform Disposabl app.'

export async function loader() {
  watchFile('./public/start.md')
  const startMdPath = join(findRepoRoot(), 'apps/app/public/start.md')
  const rawMarkdown = readFileSync(startMdPath, 'utf8')
  const body = stripLeadingH1(rawMarkdown, 'Build an App with Disposabl')
  const rendered = await renderMarkdown(body, { components: docsMarkdownComponents })
  return {
    content: rendered.content,
    markdown: rawMarkdown,
  }
}

export default function StartPage() {
  const { content } = useLoader(loader)
  const [idea, setIdea] = useState('')
  const [copied, copy] = useCopyFeedback(1800)
  const [copyFailed, setCopyFailed] = useState(false)
  const failTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const inputId = useId()

  useEffect(
    () => () => {
      if (failTimerRef.current !== undefined) clearTimeout(failTimerRef.current)
    },
    [],
  )

  const trimmedIdea = idea.trim().replace(/\s+/g, ' ')
  const promptText = trimmedIdea ? `${BASE_PROMPT} and build me ${trimmedIdea}` : BASE_PROMPT

  const handleCopyPrompt = () => {
    void copy(promptText).then((ok) => {
      if (failTimerRef.current !== undefined) clearTimeout(failTimerRef.current)
      if (ok) {
        setCopyFailed(false)
        return
      }
      setCopyFailed(true)
      failTimerRef.current = setTimeout(() => setCopyFailed(false), 2800)
    })
  }

  const siteUrl = features.siteUrl
  const startUrl = toAbsoluteUrl('/start', siteUrl)

  return (
    <>
      <SeoHead
        title={`Start with a Coding Agent · ${app.name}`}
        description={START_DESCRIPTION}
        keywords={[
          'Disposabl start',
          'Claude Code',
          'Codex',
          'Cursor',
          'Gemini CLI',
          ...features.seo.keywords,
        ]}
        path="/start"
        siteUrl={siteUrl}
        siteName={app.name}
        alternates={[
          ['text/markdown', '/start.md', 'Start Here (Markdown)'],
          ['text/plain', '/llms.txt', 'LLMs Index'],
        ]}
        jsonLd={[
          buildWebPageLd({
            name: `Start with a Coding Agent · ${app.name}`,
            description: START_DESCRIPTION,
            url: startUrl,
            image: toAbsoluteUrl('/og/start.png', siteUrl),
          }),
          buildBreadcrumbLd(
            [
              { name: app.name, path: '/' },
              { name: 'Start', path: '/start' },
            ],
            siteUrl,
          ),
        ]}
      />
      <PublicPageShell activePage="start">
        <PublicHero
          ariaLabel="Start with a coding agent"
          title="Start with your coding agent"
          subtitle="Paste one prompt into Claude Code, Codex, Cursor, Antigravity, or Gemini CLI to scaffold, sign in, and ship across iPhone, Android, Mac, and web"
        />

        <section
          className="mx-auto flex w-full max-w-[680px] flex-col gap-4 rounded-2xl border border-ds-border-strong bg-ds-surface p-5 shadow-ds-md sm:p-6"
          aria-label="Copy agent prompt"
        >
          <div className="flex flex-col gap-2">
            <div className="flex flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span className="text-[13px] font-medium text-ds-ink-secondary">Prompt to paste</span>
              <span className="font-mono text-xs text-ds-ink-muted">Markdown for agents</span>
            </div>
            <div className="rounded-xl bg-ds-surface-2 px-4 py-3.5 font-mono text-[14px] leading-[1.55] text-ds-ink wrap-anywhere select-all">
              {promptText}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={inputId} className="text-[13px] font-medium text-ds-ink-secondary">
              What are you building?{' '}
              <span className="font-normal text-ds-ink-muted">(optional)</span>
            </label>
            <input
              id={inputId}
              type="text"
              value={idea}
              onChange={(e) => setIdea(e.target.value)}
              placeholder="a habit tracker for iPhone, Mac, and web"
              autoComplete="off"
              className="min-h-11 w-full rounded-[10px] border border-ds-border-strong bg-ds-bg-editorial px-3.5 font-sans text-base text-ds-ink placeholder:text-ds-ink-muted transition-[border-color] duration-[140ms] ease-ds focus:border-ds-focus focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus motion-reduce:transition-none sm:text-[15px]"
            />
          </div>

          <div className="flex flex-col gap-2.5 pt-1 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
            <button
              type="button"
              onClick={handleCopyPrompt}
              className={`${PUB_ACCENT_CTA_CLASS} w-full sm:w-auto sm:min-w-[152px]`}
            >
              <Glyph name={copyFailed ? 'alert' : copied ? 'check' : 'copy'} size={16} />
              <span>{copyFailed ? 'Copy failed' : copied ? 'Copied' : 'Copy prompt'}</span>
            </button>
            <a href="/start.md" className={`${PUB_SECONDARY_CTA_CLASS} w-full sm:w-auto`}>
              <Glyph name="code" size={16} />
              <span>View raw /start.md</span>
            </a>
            <span className="sr-only" role="status" aria-live="polite">
              {copyFailed
                ? 'Copy failed. Select the prompt text above to copy manually.'
                : copied
                  ? 'Prompt copied to clipboard'
                  : ''}
            </span>
          </div>
        </section>

        <article
          className={`mx-auto w-full max-w-[680px] border-t border-ds-border pt-8 ${KC_PROSE_CLASS}`}
          aria-label="Agent onboarding instructions"
        >
          {content}
        </article>
      </PublicPageShell>
    </>
  )
}
