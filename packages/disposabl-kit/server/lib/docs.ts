export type DocsFormat = "html" | "markdown";

const SAFE_SLUG = /^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/;

export function selectDocsFormat(accept: string | null): DocsFormat {
  const lower = (accept ?? "").toLowerCase();
  if (!lower || lower.includes("text/html") || lower.includes("application/xhtml+xml")) return "html";
  if (lower.includes("text/markdown") || lower.includes("text/x-markdown")) return "markdown";
  return lower.includes("text/plain") && !lower.includes("*/*") ? "markdown" : "html";
}

const MIME: Record<DocsFormat, string> = {
  html: "text/html; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
};

const EXT: Record<DocsFormat, string> = { html: "html", markdown: "md" };

export async function resolveDocsStaticRoute(
  pathname: string,
  accept: string | null,
  serve: (
    assetPath: string,
    contentType: string,
    opts?: { varyAccept?: boolean; cors?: boolean },
  ) => Promise<Response | null>,
): Promise<Response> {
  const clean = pathname.replace(/\/+$/, "") || "/docs";

  if (clean === "/docs/search-index.json") {
    return (
      (await serve("/docs/search-index.json", "application/json; charset=utf-8", { cors: true })) ??
      new Response("Not Found", { status: 404 })
    );
  }

  if (clean === "/docs.md") {
    return (await serve("/docs.md", MIME.markdown, { cors: true })) ?? new Response("Not Found", { status: 404 });
  }

  if (clean === "/docs.html") {
    return (await serve("/docs.html", MIME.html)) ?? new Response("Not Found", { status: 404 });
  }

  if (clean === "/docs") {
    const fmt = selectDocsFormat(accept);
    return (
      (await serve(`/docs.${EXT[fmt]}`, MIME[fmt], { varyAccept: true, cors: fmt === "markdown" })) ??
      new Response("Not Found", { status: 404 })
    );
  }

  if (clean.startsWith("/docs/")) {
    const rest = clean.slice("/docs/".length);
    if (!rest || rest.includes("..") || !SAFE_SLUG.test(rest)) {
      return new Response("Not Found", { status: 404 });
    }
    if (rest.endsWith(".md")) {
      return (
        (await serve(`/docs/${rest}`, MIME.markdown, { cors: true })) ??
        new Response("Not Found", { status: 404 })
      );
    }
    if (rest.endsWith(".html")) {
      return (await serve(`/docs/${rest}`, MIME.html)) ?? new Response("Not Found", { status: 404 });
    }
    const fmt = selectDocsFormat(accept);
    return (
      (await serve(`/docs/${rest}.${EXT[fmt]}`, MIME[fmt], { varyAccept: true, cors: fmt === "markdown" })) ??
      new Response("Not Found", { status: 404 })
    );
  }

  return new Response("Not Found", { status: 404 });
}
