import '../components/design/tokens.css'
import { ChangelogPage } from '@disposabl/kit/client/changelog'
import {
  entryBodyMarkdown,
  formatFullChangelogMd,
} from '@disposabl/kit/client/changelog/helpers'
import type { ChangelogEntry } from '@disposabl/kit/client/changelog/types'
import { collectChangelogs } from '@disposabl/kit/scripts/changelog-build'
import { Head, useLoader, watchFile, type LoaderProps } from 'one'
import { renderMarkdown } from 'one/markdown'
import { DisposablMark } from '../components/design/Brand'
import { project } from '../lib/features'

export const hydrate = 'intent' as const

async function renderEntryBodies(entries: readonly ChangelogEntry[]) {
  return Promise.all(
    entries.map(async ({ body: _ignored, ...entry }) => {
      const md = entryBodyMarkdown(entry)
      return { ...entry, body: md ? (await renderMarkdown(md)).content : undefined }
    }),
  )
}

export async function loader({ path }: LoaderProps) {
  watchFile('../../CHANGELOG.md')
  watchFile('../../.changelog')
  const isFull = path === '/changelog-full' || path.startsWith('/changelog-full/')
  const { changelog, fullChangelog } = collectChangelogs('../..')
  const document = {
    ...changelog,
    days: await Promise.all(
      changelog.days.map(async (day) => ({
        ...day,
        entries: await renderEntryBodies(day.entries),
      })),
    ),
  }
  const fullDocument = isFull
    ? {
        ...fullChangelog,
        days: await Promise.all(
          fullChangelog.days.map(async (day) => ({
            ...day,
            entries: await renderEntryBodies(day.entries),
          })),
        ),
      }
    : null
  return {
    isFull,
    document,
    fullDocument,
    hasFullCommits: fullChangelog.totalCommits > 0,
    fullMarkdown: isFull ? formatFullChangelogMd(fullChangelog) : undefined,
  }
}

export default function ChangelogRoute() {
  const { isFull, document, fullDocument, hasFullCommits, fullMarkdown } = useLoader(loader)
  const title = `${isFull ? 'Full changelog' : 'What’s new'} · ${project.name}`
  const description = isFull
    ? `Full deterministic repository changelog for ${project.name}.`
    : `Latest updates and improvements to ${project.name}.`
  return (
    <>
      <Head>
        <title>{title}</title>
        <meta name="description" content={description} />
        <link
          rel="alternate"
          type="text/markdown"
          href={isFull ? '/changelog-full.md' : '/changelog.md'}
        />
        <link
          rel="alternate"
          type="application/json"
          href={isFull ? '/changelog-full.json' : '/changelog.json'}
        />
        {!isFull ? <link rel="alternate" type="text/markdown" href="/changelog-full.md" /> : null}
      </Head>
      <ChangelogPage
        logo={<DisposablMark size={26} />}
        defaultTechnical={isFull}
        document={document}
        fullDocument={fullDocument}
        hasFullCommits={hasFullCommits}
        fullMarkdown={fullMarkdown}
      />
    </>
  )
}
