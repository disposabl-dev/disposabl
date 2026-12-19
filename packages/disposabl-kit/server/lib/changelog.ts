export type ChangelogFormat = "html" | "markdown" | "json";

export function selectChangelogFormat(accept: string | null): ChangelogFormat {
  const lower = (accept ?? "").toLowerCase();
  if (!lower || lower.includes("text/html") || lower.includes("application/xhtml+xml")) return "html";
  if (lower.includes("text/markdown") || lower.includes("text/x-markdown")) return "markdown";
  if (lower.includes("application/json")) return "json";
  return lower.includes("text/plain") && !lower.includes("*/*") ? "markdown" : "html";
}

const MIME: Record<ChangelogFormat, string> = {
  html: "text/html; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  json: "application/json; charset=utf-8",
};

const EXT: Record<ChangelogFormat, string> = { html: "html", markdown: "md", json: "json" };

export async function resolveChangelogStaticRoute(
  base: "/changelog" | "/changelog-full",
  pathname: string,
  accept: string | null,
  serve: (assetPath: string, contentType: string, varyAccept: boolean) => Promise<Response | null>,
): Promise<Response> {
  if (pathname === `${base}.md`) {
    return (await serve(`${base}.md`, MIME.markdown, false)) ?? new Response("Not Found", { status: 404 });
  }
  if (pathname === `${base}.json`) {
    return (await serve(`${base}.json`, MIME.json, false)) ?? new Response("Not Found", { status: 404 });
  }
  if (pathname === base || pathname === `${base}/` || pathname === `${base}.html`) {
    const fmt = selectChangelogFormat(accept);
    return (await serve(`${base}.${EXT[fmt]}`, MIME[fmt], true)) ?? new Response("Page unavailable", { status: 503 });
  }
  const prefix = `${base}/`;
  if (pathname.startsWith(prefix)) {
    const m = /^(\d{4}-\d{2}-\d{2})(?:\.(md|json|html))?$/.exec(pathname.slice(prefix.length).replace(/\/+$/, ""));
    if (m) {
      const [, date, ext] = m;
      if (ext === "md") return (await serve(`${base}/${date}.md`, MIME.markdown, false)) ?? new Response("Not Found", { status: 404 });
      if (ext === "json") return (await serve(`${base}/${date}.json`, MIME.json, false)) ?? new Response("Not Found", { status: 404 });
      const fmt = selectChangelogFormat(accept);
      const assetPath = fmt === "html" ? `${base}.html` : `${base}/${date}.${EXT[fmt]}`;
      return (await serve(assetPath, MIME[fmt], true)) ?? new Response("Not Found", { status: 404 });
    }
  }
  return new Response("Not Found", { status: 404 });
}
