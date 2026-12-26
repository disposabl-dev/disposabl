import '../components/design/tokens.css'
import { BlogIndexPage, BlogPostPage } from '@disposabl/kit/client/blog'
import { docsMarkdownComponents } from '@disposabl/kit/client/docs/components'
import { collectBlog, resolveBlogByPath } from '@disposabl/kit/scripts/blog-build'
import { collectDocs } from '@disposabl/kit/scripts/docs-build'
import { Head, useLoader, watchFile, type LoaderProps } from 'one'
import { renderMarkdown } from 'one/markdown'
import { DisposablMark } from '../components/design/Brand'
import { apiEnabled, project } from '../lib/features'

export const hydrate = 'intent' as const

export async function loader({ path }: LoaderProps) {
  watchFile('../../blog')
  const blog = collectBlog('../..')
  const hasDocs = collectDocs('../..').hasDocs
  const resolved = resolveBlogByPath(blog, path)
  if (!resolved.isIndex && !resolved.post) {
    throw new Response('Not Found', { status: 404 })
  }
  if (resolved.isIndex) {
    return {
      isIndex: true as const,
      index: {
        appName: blog.appName,
        posts: blog.posts.map(
          ({ body: _b, markdown: _m, filePath: _f, relPath: _r, headings: _h, ...summary }) =>
            summary,
        ),
        tags: blog.tags,
        hasDocs,
        hasOpenApi: apiEnabled,
      },
    }
  }
  const post = resolved.post!
  const rendered = await renderMarkdown(post.body, {
    components: docsMarkdownComponents,
  })
  return {
    isIndex: false as const,
    appName: blog.appName,
    hasDocs,
    hasOpenApi: apiEnabled,
    post: {
      slug: post.slug,
      href: post.href,
      mdHref: post.mdHref,
      title: post.title,
      description: post.description,
      date: post.date,
      dateLabel: post.dateLabel,
      author: post.author,
      authorRole: post.authorRole,
      tags: post.tags,
      readingTime: post.readingTime,
      cover: post.cover,
      featured: post.featured,
      headings:
        rendered.headings.length > 0
          ? rendered.headings.map((h) => ({ id: h.id, title: h.title, depth: h.level }))
          : post.headings,
      content: rendered.content,
      markdown: post.markdown,
      prev: resolved.prev,
      next: resolved.next,
    },
  }
}

export default function BlogRoute() {
  const data = useLoader(loader)
  if (data.isIndex) {
    return (
      <>
        <Head>
          <title>{`Blog · ${project.name}`}</title>
          <meta
            name="description"
            content={`Stories, releases, and updates from ${project.name}.`}
          />
          <link rel="alternate" type="application/rss+xml" href="/blog/rss.xml" />
          <link rel="alternate" type="text/markdown" href="/blog.md" />
          <link rel="alternate" type="text/plain" href="/llms.txt" />
        </Head>
        <BlogIndexPage document={data.index} logo={<DisposablMark size={24} />} />
      </>
    )
  }
  const { post, appName, hasDocs, hasOpenApi } = data
  return (
    <>
      <Head>
        <title>{`${post.title} · Blog · ${project.name}`}</title>
        <meta name="description" content={post.description} />
        <link rel="alternate" type="text/markdown" href={post.mdHref} />
        <link rel="alternate" type="application/rss+xml" href="/blog/rss.xml" />
      </Head>
      <BlogPostPage
        appName={appName}
        post={post}
        logo={<DisposablMark size={24} />}
        hasDocs={hasDocs}
        hasOpenApi={hasOpenApi}
      />
    </>
  )
}
