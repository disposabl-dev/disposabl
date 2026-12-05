import type { HttpRouter } from "convex/server";
import { readRequestText } from "../../../disposabl-kit/server/requests";
import { internal } from "../_generated/api";
import { env, httpAction } from "../_generated/server";
import type { Provider } from "./validators";

const callback = "/dashboard/connections/callback";
const validState = /^[A-Za-z0-9_-]{43}$/;
const validCode = /^[A-Za-z0-9._~-]{1,4096}$/;
const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]!);

function page(body: string, status = 200, referrerPolicy: "no-referrer" | "same-origin" = "no-referrer") {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connect to Disposabl</title></head><body><main>${body}</main></body></html>`, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": referrerPolicy,
      "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

const done = () => page("<h1>Connected</h1><p>You can close this tab and return to Disposabl.</p>");
const failed = () => page("<h1>Connection incomplete</h1><p>Start a new connection from Disposabl and try again.</p>", 400);

function complete(provider: Provider) {
  return httpAction(async (ctx, request) => {
    const params = new URL(request.url).searchParams;
    const code = params.get("code") ?? "";
    const state = params.get("state") ?? "";
    if (!validCode.test(code) || !validState.test(state)) return failed();
    try {
      const result = await ctx.runAction(internal.connections.actions.oauth.complete, { provider, code, state });
      if (result.status === "install") {
        return page(`<h1>Install the GitHub App</h1><p><a href="${escape(result.installUrl)}" target="_blank" rel="noopener noreferrer">Install on GitHub</a></p><p>After installing, <a href="${escape(result.continueUrl)}">continue connecting</a>.</p>`);
      }
      if (result.status === "choose") {
        const choices = result.accounts.map(account => `<button name="installationId" value="${escape(account.installationId)}">${escape(account.owner)}</button>`).join("");
        return page(`<h1>Choose a GitHub account</h1><form method="post" action="${callback}/github"><input name="state" type="hidden" value="${state}">${choices}</form>`, 200, "same-origin");
      }
      return done();
    } catch {
      return failed();
    }
  });
}

const selectGithub = httpAction(async (ctx, request) => {
  if (request.headers.get("Origin") !== new URL(env.CONVEX_SITE_URL).origin) return failed();
  if (request.headers.get("Content-Type")?.split(";")[0] !== "application/x-www-form-urlencoded") return failed();
  const form = await readRequestText(request);
  if (form === null || form.length > 1024) return failed();
  const params = new URLSearchParams(form);
  const state = params.get("state") ?? "";
  const installationId = params.get("installationId") ?? "";
  if (!validState.test(state) || !/^[1-9][0-9]{0,19}$/.test(installationId)) return failed();
  try {
    await ctx.runAction(internal.connections.actions.oauth.selectGithub, { state, installationId });
    return done();
  } catch {
    return failed();
  }
});

const applePath = "/dashboard/connections/apple";
const macosPath = `${applePath}/macos`;

const appleForm = httpAction(async (ctx, request) => {
  const state = new URL(request.url).searchParams.get("state") ?? "";
  if (!validState.test(state) || !await ctx.runAction(internal.connections.apple.actions.active, { state })) return failed();
  return page(`<h1>Connect App Store Connect</h1>
<p>Use an Admin team key to let Disposabl sign iOS builds and send them to your internal TestFlight group.</p>
<p><a href="https://appstoreconnect.apple.com/access/integrations/api" target="_blank" rel="noopener noreferrer">Open App Store Connect</a></p>
<form method="post" action="${applePath}" enctype="multipart/form-data" autocomplete="off">
<input name="state" type="hidden" value="${state}">
<p><label>Issuer ID <input name="issuerId" required maxlength="36" autocapitalize="none" spellcheck="false"></label></p>
<p><label>Key ID <input name="keyId" required maxlength="10" autocapitalize="none" spellcheck="false"></label></p>
<p><label>Private key (.p8) <input type="file" name="privateKey" accept=".p8" required></label></p>
<button>Connect Apple</button>
</form>`, 200, "same-origin");
});

const saveApple = httpAction(async (ctx, request) => {
  if (request.headers.get("Origin") !== new URL(env.CONVEX_SITE_URL).origin) return failed();
  const type = request.headers.get("Content-Type") ?? "";
  if (!type.startsWith("multipart/form-data;")) return failed();
  const body = await readRequestText(request, 8192);
  if (body === null) return failed();
  try {
    const form = await new Response(body, { headers: { "Content-Type": type } }).formData();
    const state = form.get("state");
    const issuer = form.get("issuerId");
    const key = form.get("keyId");
    const file = form.get("privateKey");
    if (typeof state !== "string" || !validState.test(state) || typeof issuer !== "string" || issuer.length > 36 ||
        typeof key !== "string" || key.length > 10 || !file || typeof file === "string" ||
        !file.name.toLowerCase().endsWith(".p8") || file.size < 1 || file.size > 2048) return failed();
    const issuerId = issuer.trim();
    const keyId = key.trim();
    const privateKey = (await file.text()).trim();
    const macos = await ctx.runAction(internal.connections.apple.actions.save, { state, issuerId, keyId, privateKey });
    return page(`<h1>Apple connected</h1><p>You can close this tab and return to Disposabl.</p>
<p><a href="${escape(macos.url)}">Set up macOS signing</a></p>`);
  } catch {
    return page("<h1>Apple connection incomplete</h1><p>Check the App Store Connect Admin team key and try a new connection from Disposabl.</p>", 400);
  }
});

function macosPage(state: string, connected: boolean, error = "") {
  return page(`<h1>macOS signing</h1>
<p>${connected ? "macOS signing is connected. Use these steps to replace the certificate." : "Your Apple team is connected. Add a certificate to sign and notarize Mac releases."}</p>
${error ? `<p role="alert">${escape(error)}</p>` : ""}
<ol>
<li><a href="${macosPath}?state=${state}&amp;download=1">Download the certificate request</a>.</li>
<li>In <a href="https://developer.apple.com/account/resources/certificates/add" target="_blank" rel="noopener noreferrer">Apple Developer</a>, select <strong>Developer ID Application</strong> and <strong>G2 Sub-CA</strong>. Upload the request, then download the certificate.</li>
<li>Upload the certificate below.</li>
</ol>
<form method="post" action="${macosPath}" enctype="multipart/form-data">
<input name="state" type="hidden" value="${state}">
<p><label>Developer ID certificate (.cer) <input type="file" name="certificate" accept=".cer" required></label></p>
<button>Connect macOS signing</button>
</form>`, error ? 400 : 200, "same-origin");
}

const macosForm = httpAction(async (ctx, request) => {
  const query = new URL(request.url).searchParams;
  const state = query.get("state") ?? "";
  if (!validState.test(state)) return failed();
  const setup = await ctx.runAction(internal.connections.apple.actions.beginMacos, { state }).catch(() => null);
  if (!setup) return failed();
  if (query.get("download") === "1") {
    return new Response(setup.csr, { headers: {
      "Content-Type": "application/pkcs10", "Content-Disposition": 'attachment; filename="Disposabl.certSigningRequest"',
      "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
    } });
  }
  return macosPage(state, (setup.expiresAt ?? 0) > Date.now());
});

const saveMacos = httpAction(async (ctx, request) => {
  if (request.headers.get("Origin") !== new URL(env.CONVEX_SITE_URL).origin) return failed();
  const type = request.headers.get("Content-Type") ?? "";
  const size = Number(request.headers.get("Content-Length"));
  if (!type.startsWith("multipart/form-data;") || size < 1 || size > 12_288) return failed();
  const reader = request.body?.getReader();
  if (!reader) return failed();
  const payload = new Uint8Array(size);
  let offset = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (offset + chunk.value.length > size) {
        await reader.cancel();
        return failed();
      }
      payload.set(chunk.value, offset);
      offset += chunk.value.length;
    }
    if (offset !== size) return failed();
    const form = await new Response(payload, { headers: { "Content-Type": type } }).formData();
    const state = form.get("state");
    const file = form.get("certificate");
    if (typeof state !== "string" || !validState.test(state) || !file || typeof file === "string" ||
        !file.name.toLowerCase().endsWith(".cer") || file.size < 1 || file.size > 8192) return failed();
    const certificate = btoa(String.fromCharCode(...new Uint8Array(await file.arrayBuffer())));
    try {
      await ctx.runAction(internal.connections.apple.actions.saveMacos, { state, certificate });
      return page("<h1>macOS signing connected</h1><p>Production Mac releases will be signed and notarized. You can close this tab.</p>");
    } catch {
      const setup = await ctx.runAction(internal.connections.apple.actions.beginMacos, { state }).catch(() => null);
      if (!setup) return failed();
      return macosPage(state, (setup.expiresAt ?? 0) > Date.now(),
        "Use the Developer ID Application certificate issued by your connected Apple team for this request.");
    }
  } catch {
    return failed();
  }
});

export function registerProviderConnections(http: HttpRouter) {
  http.route({ path: applePath, method: "GET", handler: appleForm });
  http.route({ path: applePath, method: "POST", handler: saveApple });
  http.route({ path: macosPath, method: "GET", handler: macosForm });
  http.route({ path: macosPath, method: "POST", handler: saveMacos });
  http.route({ path: `${callback}/github`, method: "GET", handler: complete("github") });
  http.route({ path: `${callback}/convex`, method: "GET", handler: complete("convex") });
  http.route({ path: `${callback}/github`, method: "POST", handler: selectGithub });
}
