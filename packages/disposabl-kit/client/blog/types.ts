import type { DocHeading } from '../docs/types'

export interface BlogPostSummary {
  slug: string
  href: string
  mdHref: string
  title: string
  description: string
  date: string
  dateLabel: string
  author?: string
  authorRole?: string
  tags: string[]
  readingTime: string
  cover?: string
  featured?: boolean
}

export interface BlogPostData<TContent = unknown> extends BlogPostSummary {
  headings: DocHeading[]
  content: TContent
  markdown: string
  prev?: { title: string; href: string } | null
  next?: { title: string; href: string } | null
}

export interface BlogIndexDocument {
  appName: string
  posts: BlogPostSummary[]
  tags: string[]
  hasDocs: boolean
  hasOpenApi: boolean
}
