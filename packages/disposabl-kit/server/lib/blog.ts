export type BlogFormat = "html" | "markdown" | "json";

const SAFE_SLUG = /^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/;

export function selectBlogFormat(accept: string | null): BlogFormat {
  const lower = (accept ?? "").toLowerCase();
  if (!lower || lower.includes("text/html") || lower.includes("application/xhtml+xml")) return "html";
  if (lower.includes("text/markdown") || lower.includes("text/x-markdown")) return "markdown";
  if (lower.includes("application/json")) return "json";
  return lower.includes("text/plain") && !lower.includes("*/*") ? "markdown" : "html";
}

const MIME: Record<BlogFormat, string> = {
  html: "text/html; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  json: "application/json; charset=utf-8",
};

const EXT: Record<BlogFormat, string> = { html: "html", markdown: "md", json: "json" };

export async function resolveBlogStaticRoute(
  pathname: string,
  accept: string | null,
  serve: (
    assetPath: string,
    contentType: string,
    opts?: { varyAccept?: boolean; cors?: boolean },
  ) => Promise<Response | null>,
): Promise<Response> {
  const clean = pathname.replace(/\/+$/, "") || "/blog";

  if (clean === "/blog/rss.xml") {
    return (
      (await serve("/blog/rss.xml", "application/rss+xml; charset=utf-8", { cors: true })) ??
      new Response("Not Found", { status: 404 })
    );
  }
  if (clean === "/blog.json") {
    return (await serve("/blog.json", MIME.json, { cors: true })) ?? new Response("Not Found", { status: 404 });
  }
  if (clean === "/blog.md") {
    return (await serve("/blog.md", MIME.markdown, { cors: true })) ?? new Response("Not Found", { status: 404 });
  }
  if (clean === "/blog.html") {
    return (await serve("/blog.html", MIME.html)) ?? new Response("Not Found", { status: 404 });
  }
  if (clean === "/blog") {
    const fmt = selectBlogFormat(accept);
    return (
      (await serve(`/blog.${EXT[fmt]}`, MIME[fmt], { varyAccept: true, cors: fmt !== "html" })) ??
      new Response("Not Found", { status: 404 })
    );
  }

  if (clean.startsWith("/blog/")) {
    const rest = clean.slice("/blog/".length);
    if (!rest || rest.includes("..") || !SAFE_SLUG.test(rest)) {
      return new Response("Not Found", { status: 404 });
    }
    if (rest.endsWith(".md")) {
      return (
        (await serve(`/blog/${rest}`, MIME.markdown, { cors: true })) ??
        new Response("Not Found", { status: 404 })
      );
    }
    if (rest.endsWith(".html")) {
      return (await serve(`/blog/${rest}`, MIME.html)) ?? new Response("Not Found", { status: 404 });
    }
    const fmt = selectBlogFormat(accept);
    const asset = fmt === "markdown" ? `/blog/${rest}.md` : `/blog/${rest}.html`;
    return (
      (await serve(asset, fmt === "markdown" ? MIME.markdown : MIME.html, {
        varyAccept: true,
        cors: fmt === "markdown",
      })) ?? new Response("Not Found", { status: 404 })
    );
  }

  return new Response("Not Found", { status: 404 });
}
