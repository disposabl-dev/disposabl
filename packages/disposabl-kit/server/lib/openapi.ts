export type OpenApiFormat = "html" | "json" | "markdown";

export function selectOpenApiFormat(accept: string | null): OpenApiFormat {
  const lower = (accept ?? "").toLowerCase();
  if (!lower || lower.includes("text/html") || lower.includes("application/xhtml+xml")) return "html";
  if (lower.includes("application/json") || lower.includes("application/vnd.oai.openapi+json")) return "json";
  if (lower.includes("text/markdown") || lower.includes("text/x-markdown")) return "markdown";
  return lower.includes("text/plain") && !lower.includes("*/*") ? "markdown" : "html";
}

const MIME: Record<OpenApiFormat, string> = {
  html: "text/html; charset=utf-8",
  json: "application/json; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
};

const EXT: Record<OpenApiFormat, string> = { html: "html", json: "json", markdown: "md" };

export async function resolveOpenApiStaticRoute(
  pathname: string,
  accept: string | null,
  serve: (
    assetPath: string,
    contentType: string,
    opts?: { varyAccept?: boolean; cors?: boolean },
  ) => Promise<Response | null>,
): Promise<Response> {
  const clean = pathname.replace(/\/+$/, "") || "/openapi";
  if (clean === "/openapi.json") {
    return (await serve("/openapi.json", MIME.json, { cors: true })) ?? new Response("Not Found", { status: 404 });
  }
  if (clean === "/openapi.md") {
    return (await serve("/openapi.md", MIME.markdown, { cors: true })) ?? new Response("Not Found", { status: 404 });
  }
  if (clean === "/openapi.html") {
    return (await serve("/openapi.html", MIME.html)) ?? new Response("Not Found", { status: 404 });
  }
  if (clean === "/openapi") {
    const fmt = selectOpenApiFormat(accept);
    const asset = `/openapi.${EXT[fmt]}`;
    return (
      (await serve(asset, MIME[fmt], { varyAccept: true, cors: fmt !== "html" })) ??
      new Response("Not Found", { status: 404 })
    );
  }
  return new Response("Not Found", { status: 404 });
}
