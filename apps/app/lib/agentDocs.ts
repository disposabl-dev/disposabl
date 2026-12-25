import { posix } from 'node:path'

export interface AgentDocLinkTarget {
  relPath: string
  href: string
  mdHref: string
}

// Resolve kit links against the source file, since index.md loses its filename in the URL.
export function rewriteAgentDocLinks(
  content: string,
  relPath: string,
  pages: readonly AgentDocLinkTarget[],
  mode: 'href' | 'mdHref',
): string {
  if (!relPath.startsWith('agent/')) return content
  const directory = posix.dirname(relPath)
  return content.replace(/\]\(([^\s():?#]+\.md)(?=[?#)])/g, (match, link: string) => {
    const target = posix.join(directory, link)
    const doc = pages.find((candidate) => candidate.relPath === target)
    return doc ? `](${doc[mode]}` : match
  })
}
