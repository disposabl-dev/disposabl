import {
  formatChangelogDayMd,
  formatChangelogMd,
  formatFullChangelogDayMd,
  formatFullChangelogMd,
} from "../../client/changelog/helpers";
import type {
  ChangelogDay,
  ChangelogDocument,
  FullChangelogDay,
  FullChangelogDocument,
} from "../../client/changelog/types";

const CONTENT_HEADERS = {
  "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
  "X-Content-Type-Options": "nosniff",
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

async function resolveDocRoutes<
  Doc extends { appName: string; days: readonly Day[] },
  Day extends { date: string },
>(
  base: string,
  pathname: string,
  accept: string | null,
  doc: Doc,
  renderDocMd: (d: Doc) => string,
  renderDayMd: (appName: string, day: Day) => string,
  readPageHtml: (assetPath: string) => Promise<Response | null>,
): Promise<Response> {
  if (pathname === `${base}.md`) return textResponse(renderDocMd(doc), "text/markdown; charset=utf-8");
  if (pathname === `${base}.json`) {
    return textResponse(JSON.stringify(doc, null, 2) + "\n", "application/json; charset=utf-8");
  }

  const respondDoc = async (jsonPayload: Doc | Day, markdown: () => string): Promise<Response> => {
    const format = selectChangelogFormat(accept);
    if (format === "markdown") return textResponse(markdown(), "text/markdown; charset=utf-8", true);
    if (format === "json") {
      return textResponse(JSON.stringify(jsonPayload, null, 2) + "\n", "application/json; charset=utf-8", true);
    }
    return (await readPageHtml(`${base}.html`)) ?? new Response("Page unavailable", { status: 503 });
  };

  if (pathname === base || pathname === `${base}/` || pathname === `${base}.html`) {
    return respondDoc(doc, () => renderDocMd(doc));
  }

  const prefix = `${base}/`;
  if (pathname.startsWith(prefix)) {
    const rest = pathname.slice(prefix.length).replace(/\/+$/, "");
    const m = /^(\d{4}-\d{2}-\d{2})(?:\.(md|json|html))?$/.exec(rest);
    if (m) {
      const day = doc.days.find((d) => d.date === m[1]);
      if (!day) return new Response("Not Found", { status: 404 });
      if (m[2] === "md") return textResponse(renderDayMd(doc.appName, day), "text/markdown; charset=utf-8");
      if (m[2] === "json") {
        return textResponse(JSON.stringify(day, null, 2) + "\n", "application/json; charset=utf-8");
      }
      return respondDoc(day, () => renderDayMd(doc.appName, day));
    }
  }

  return new Response("Not Found", { status: 404 });
}

export function resolveChangelogResponse(
  pathname: string,
  accept: string | null,
  doc: ChangelogDocument,
  readPageHtml: (assetPath: string) => Promise<Response | null>,
): Promise<Response> {
  return resolveDocRoutes<ChangelogDocument, ChangelogDay>(
    "/changelog",
    pathname,
    accept,
    doc,
    formatChangelogMd,
    formatChangelogDayMd,
    readPageHtml,
  );
}

export function resolveFullChangelogResponse(
  pathname: string,
  accept: string | null,
  doc: FullChangelogDocument,
  readPageHtml: (assetPath: string) => Promise<Response | null>,
): Promise<Response> {
  return resolveDocRoutes<FullChangelogDocument, FullChangelogDay>(
    "/changelog-full",
    pathname,
    accept,
    doc,
    formatFullChangelogMd,
    formatFullChangelogDayMd,
    readPageHtml,
  );
}
