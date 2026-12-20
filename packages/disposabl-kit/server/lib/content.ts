export type StaticAssetServe = (
  assetPath: string,
  contentType: string,
  opts?: { varyAccept?: boolean; cors?: boolean },
) => Promise<Response | null>;

type Format = "html" | "markdown" | "json";

const SAFE_SLUG = /^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/;
const MIME: Record<Format, string> = {
  html: "text/html; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  json: "application/json; charset=utf-8",
};
const EXT: Record<Format, string> = { html: "html", markdown: "md", json: "json" };
const notFound = () => new Response("Not Found", { status: 404 });

export function negotiateFormat(accept: string | null, allowJson: boolean): Format {
  const lower = (accept ?? "").toLowerCase();
  if (!lower || lower.includes("text/html") || lower.includes("application/xhtml+xml")) return "html";
  if (allowJson && (lower.includes("application/json") || lower.includes("application/vnd.oai.openapi+json"))) {
    return "json";
  }
  if (lower.includes("text/markdown") || lower.includes("text/x-markdown")) return "markdown";
  return lower.includes("text/plain") && !lower.includes("*/*") ? "markdown" : "html";
}

export async function resolveOpenApiStaticRoute(
  pathname: string,
  accept: string | null,
  serve: StaticAssetServe,
): Promise<Response> {
  const clean = pathname.replace(/\/+$/, "") || "/openapi";
  if (clean === "/openapi.json") return (await serve("/openapi.json", MIME.json, { cors: true })) ?? notFound();
  if (clean === "/openapi.md") return (await serve("/openapi.md", MIME.markdown, { cors: true })) ?? notFound();
  if (clean === "/openapi.html") return (await serve("/openapi.html", MIME.html)) ?? notFound();
  if (clean !== "/openapi") return notFound();
  const fmt = negotiateFormat(accept, true);
  return (await serve(`/openapi.${EXT[fmt]}`, MIME[fmt], { varyAccept: true, cors: fmt !== "html" })) ?? notFound();
}

export async function resolveSectionStaticRoute(
  base: "/docs" | "/blog",
  pathname: string,
  accept: string | null,
  serve: StaticAssetServe,
): Promise<Response> {
  const clean = pathname.replace(/\/+$/, "") || base;
  const isBlog = base === "/blog";

  if (isBlog && clean === "/blog/rss.xml") {
    return (await serve("/blog/rss.xml", "application/rss+xml; charset=utf-8", { cors: true })) ?? notFound();
  }
  if (!isBlog && clean === "/docs/search-index.json") {
    return (await serve("/docs/search-index.json", MIME.json, { cors: true })) ?? notFound();
  }
  if (isBlog && clean === "/blog.json") {
    return (await serve("/blog.json", MIME.json, { cors: true })) ?? notFound();
  }
  if (clean === `${base}.md`) return (await serve(`${base}.md`, MIME.markdown, { cors: true })) ?? notFound();
  if (clean === `${base}.html`) return (await serve(`${base}.html`, MIME.html)) ?? notFound();
  if (clean === base) {
    const fmt = negotiateFormat(accept, isBlog);
    return (await serve(`${base}.${EXT[fmt]}`, MIME[fmt], { varyAccept: true, cors: fmt !== "html" })) ?? notFound();
  }

  const prefix = `${base}/`;
  if (!clean.startsWith(prefix)) return notFound();
  const rest = clean.slice(prefix.length);
  if (!rest || rest.includes("..") || !SAFE_SLUG.test(rest)) return notFound();
  if (rest.endsWith(".md")) return (await serve(`${prefix}${rest}`, MIME.markdown, { cors: true })) ?? notFound();
  if (rest.endsWith(".html")) return (await serve(`${prefix}${rest}`, MIME.html)) ?? notFound();

  const fmt = negotiateFormat(accept, false);
  return (
    (await serve(`${prefix}${rest}.${EXT[fmt]}`, MIME[fmt], { varyAccept: true, cors: fmt === "markdown" })) ??
    notFound()
  );
}

export const resolveDocsStaticRoute = (pathname: string, accept: string | null, serve: StaticAssetServe) =>
  resolveSectionStaticRoute("/docs", pathname, accept, serve);

export const resolveBlogStaticRoute = (pathname: string, accept: string | null, serve: StaticAssetServe) =>
  resolveSectionStaticRoute("/blog", pathname, accept, serve);
