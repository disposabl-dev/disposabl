export interface StartRouteTarget {
  assetPath: "/start.html" | "/start.md";
  contentType: "text/html; charset=utf-8" | "text/markdown; charset=utf-8";
  varyAccept: boolean;
  cors: boolean;
}

export function prefersStartHtml(accept: string | null): boolean {
  if (!accept) return false;
  let wantsHtml = false;
  for (const part of accept.toLowerCase().split(",")) {
    const [rawType, ...params] = part.trim().split(";");
    const type = (rawType ?? "").trim();
    if (!type) continue;
    let q = 1;
    for (const param of params) {
      const [key, value] = param.trim().split("=");
      if (key?.trim() === "q" && value !== undefined) {
        const parsed = Number.parseFloat(value.trim());
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    if (q <= 0) continue;
    if (type === "text/markdown" || type === "text/x-markdown") return false;
    if (type === "text/html" || type === "application/xhtml+xml") wantsHtml = true;
  }
  return wantsHtml;
}

export function resolveStartRouteTarget(
  pathname: string,
  accept: string | null,
): StartRouteTarget {
  const clean = pathname.replace(/\/+$/, "") || "/";
  if (clean === "/start.md") {
    return {
      assetPath: "/start.md",
      contentType: "text/markdown; charset=utf-8",
      varyAccept: false,
      cors: true,
    };
  }
  if (clean === "/start.html") {
    return {
      assetPath: "/start.html",
      contentType: "text/html; charset=utf-8",
      varyAccept: false,
      cors: false,
    };
  }
  if (prefersStartHtml(accept)) {
    return {
      assetPath: "/start.html",
      contentType: "text/html; charset=utf-8",
      varyAccept: true,
      cors: false,
    };
  }
  return {
    assetPath: "/start.md",
    contentType: "text/markdown; charset=utf-8",
    varyAccept: true,
    cors: true,
  };
}
