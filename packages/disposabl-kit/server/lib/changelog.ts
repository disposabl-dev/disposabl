import type { ChangelogDay, ChangelogDocument } from "../../client/changelog/types";

const CONTENT_HEADERS = {
  "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
  "X-Content-Type-Options": "nosniff",
} as const;

const HTML_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": "frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  Vary: "Accept",
} as const;

export function selectChangelogFormat(accept: string | null): "html" | "markdown" | "json" {
  const lower = (accept ?? "").toLowerCase();
  if (!lower || lower.includes("text/html") || lower.includes("application/xhtml+xml")) return "html";
  if (lower.includes("text/markdown") || lower.includes("text/x-markdown")) return "markdown";
  if (lower.includes("application/json")) return "json";
  return lower.includes("text/plain") && !lower.includes("*/*") ? "markdown" : "html";
}

function textResponse(body: string, contentType: string, vary = false): Response {
  return new Response(body, {
    status: 200,
    headers: {
      ...CONTENT_HEADERS,
      "Content-Type": contentType,
      ...(vary ? { Vary: "Accept" } : {}),
    },
  });
}

export async function resolveChangelogResponse(
  pathname: string,
  accept: string | null,
  doc: ChangelogDocument,
  readPageHtml: (assetPath: string) => Promise<Response | null>,
): Promise<Response> {
  if (pathname === "/changelog.md") {
    return textResponse(doc.markdown, "text/markdown; charset=utf-8");
  }
  if (pathname === "/changelog.json") {
    return textResponse(JSON.stringify(doc, null, 2) + "\n", "application/json; charset=utf-8");
  }

  const respondDoc = async (
    assetPath: string,
    jsonPayload: ChangelogDocument | ChangelogDay,
    markdown: string,
  ): Promise<Response> => {
    const format = selectChangelogFormat(accept);
    if (format === "markdown") return textResponse(markdown, "text/markdown; charset=utf-8", true);
    if (format === "json") {
      return textResponse(JSON.stringify(jsonPayload, null, 2) + "\n", "application/json; charset=utf-8", true);
    }
    const page = await readPageHtml(assetPath);
    if (!page) return new Response("Page unavailable", { status: 503 });
    return new Response(page.body, { status: 200, headers: HTML_HEADERS });
  };

  if (pathname === "/changelog" || pathname === "/changelog/" || pathname === "/changelog.html") {
    return respondDoc("/changelog.html", doc, doc.markdown);
  }

  if (pathname.startsWith("/changelog/")) {
    const rest = pathname.slice("/changelog/".length).replace(/\/+$/, "");
    const mdMatch = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(rest);
    if (mdMatch) {
      const day = doc.days.find((d) => d.date === mdMatch[1]);
      return day ? textResponse(day.markdown, "text/markdown; charset=utf-8") : new Response("Not Found", { status: 404 });
    }
    const jsonMatch = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(rest);
    if (jsonMatch) {
      const day = doc.days.find((d) => d.date === jsonMatch[1]);
      return day
        ? textResponse(JSON.stringify(day, null, 2) + "\n", "application/json; charset=utf-8")
        : new Response("Not Found", { status: 404 });
    }
    const htmlMatch = /^(\d{4}-\d{2}-\d{2})(?:\.html)?$/.exec(rest);
    if (htmlMatch) {
      const day = doc.days.find((d) => d.date === htmlMatch[1]);
      if (day) return respondDoc(`/changelog/${day.date}.html`, day, day.markdown);
    }
  }

  return new Response("Not Found", { status: 404 });
}
