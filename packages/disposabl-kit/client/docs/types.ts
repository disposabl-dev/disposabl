export interface DocHeading {
  depth: number
  title: string
  id: string
}

export interface DocNavItem {
  slug: string
  href: string
  title: string
  description?: string
  badge?: string
  order: number
}

export interface DocNavSection {
  id: string
  title: string
  order: number
  items: DocNavItem[]
}

export interface DocSearchEntry {
  slug: string
  href: string
  title: string
  section: string
  description: string
  headings: string[]
  excerpt: string
}

export interface DocPageData<TContent = unknown> {
  slug: string
  href: string
  mdHref: string
  title: string
  description?: string
  section: string
  badge?: string
  headings: DocHeading[]
  content: TContent
  markdown: string
  prev?: { title: string; href: string } | null
  next?: { title: string; href: string } | null
}

export interface DocsSiteMetadata {
  appName: string
  sections: DocNavSection[]
  hasOpenApi: boolean
  totalPages: number
}
