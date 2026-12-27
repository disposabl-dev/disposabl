import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";

export function parseFlags(tokens, allowed) {
  const specs = Array.isArray(allowed)
    ? Object.fromEntries(allowed.map((k) => [k, "string"]))
    : allowed;
  const out = {};
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const eq = tok.indexOf("=");
    const name = eq > 0 ? tok.slice(0, eq) : tok;
    const spec = specs[name];
    if (!spec) throw new Error(`Unknown option "${name}".`);
    if (spec === "boolean") out[name] = eq > 0 ? tok.slice(eq + 1) !== "false" : true;
    else {
      const val = eq > 0 ? tok.slice(eq + 1) : tokens[++i];
      if (val === undefined) throw new Error(`Option ${name} requires a value.`);
      out[name] = val;
    }
  }
  return out;
}

export const readLocalFile = (filePath) => {
  const full = resolve(filePath);
  return { fileName: basename(full), content: readFileSync(full, "utf8") };
};

export async function resolveApp(appRef, callApi) {
  const clean = appRef?.trim();
  if (!clean) throw new Error("Missing required option --app <slug|id>.");
  const apps = await callApi("apps/list", "GET", {});
  const hit = (Array.isArray(apps) ? apps : []).find(
    (e) => e?.app && (e.app.appId === clean || e.app.slug?.toLowerCase() === clean.toLowerCase()),
  );
  if (!hit?.app?.appId)
    throw new Error(
      `Could not find app "${clean}". Run \`disposabl apps list\` to view your apps.`,
    );
  return hit.app;
}

export function buildApnsSavePayload(tokens) {
  const o = parseFlags(tokens, [
    "--key",
    "--team",
    "--team-id",
    "--key-id",
    "--env",
    "--environment",
  ]);
  const env = (o["--env"] || o["--environment"])?.trim().toLowerCase();
  if (env && !["both", "production", "sandbox"].includes(env))
    throw new Error(`Invalid APNs environment "${env}". Choose both, production, or sandbox.`);
  const file = o["--key"] ? readLocalFile(o["--key"]) : null;
  const teamId = o["--team"] || o["--team-id"];
  return {
    ...(teamId ? { teamId } : {}),
    ...(o["--key-id"] ? { keyId: o["--key-id"] } : {}),
    ...(file ? { privateKey: file.content, fileName: file.fileName } : {}),
    ...(env ? { environment: env } : {}),
  };
}

function readLocalManifest(manifestPath, app, cwd) {
  const explicit = Boolean(manifestPath);
  const fullPath = resolve(cwd, manifestPath || "disposabl.json");
  if (!existsSync(fullPath)) {
    if (explicit) throw new Error(`Manifest file not found: ${fullPath}`);
    return null;
  }
  let p;
  try {
    p = JSON.parse(readFileSync(fullPath, "utf8"));
  } catch {
    if (explicit) throw new Error(`Invalid JSON in manifest file: ${fullPath}`);
    return null;
  }
  const str = (v) => (typeof v === "string" ? v.trim() : "");
  if (!explicit) {
    const slug = app.slug?.toLowerCase();
    const pkg = app.packageName?.toLowerCase();
    if (!(
      (slug && str(p?.scheme).toLowerCase() === slug) ||
      (pkg && [str(p?.id), str(p?.androidId)].map((s) => s.toLowerCase()).includes(pkg))
    ))
      return null;
  }
  const platforms = Array.isArray(p?.platforms)
    ? p.platforms
        .map(str)
        .map((s) => s.toLowerCase())
        .filter(Boolean)
    : [];
  const bundleId = str(p?.id);
  const packageName = str(p?.androidId) || bundleId;
  return {
    ...(platforms.length ? { manifestPlatforms: platforms } : {}),
    ...(bundleId ? { bundleId } : {}),
    ...(packageName ? { packageName } : {}),
  };
}

export async function runNotificationsCommand({
  bin,
  tail,
  showHelp,
  callApi,
  output,
  logError = (m) => console.error(m),
  cwd = process.cwd(),
}) {
  if (showHelp || !tail.length) {
    return console.log(
      [
        `Usage: ${bin} notifications <subcommand> [options]`,
        "",
        "Subcommands:",
        "  status          --app <slug|id>                      Show notifications status and provider state",
        "  enable          --app <slug|id> [--manifest <path>]  Check disposabl.json, verify credentials, and provision push",
        "  disable         --app <slug|id>                      Disable notifications for an app",
        "  connect-google                                       Get a Google Cloud OAuth link for Android push",
        "  connect-apns    --key <AuthKey_*.p8> --team <ID> [--key-id <ID>] [--env <both|production|sandbox>]",
      ].join("\n"),
    );
  }
  const [sub, ...rest] = tail;
  if (sub === "connect-google") {
    if (rest.length) throw new Error(`Unexpected argument "${rest[0]}".`);
    return output(await callApi("connections/startFlow", "POST", { provider: "googleCloud" }));
  }
  if (sub === "connect-apns")
    return output(await callApi("connections/save", "POST", { apns: buildApnsSavePayload(rest) }));
  if (sub === "status" || sub === "disable") {
    const app = await resolveApp(parseFlags(rest, ["--app"])["--app"], callApi);
    return output(
      await callApi(`notifications/${sub}`, sub === "status" ? "GET" : "POST", {
        appId: app.appId,
      }),
    );
  }
  if (sub === "enable") {
    const opts = parseFlags(rest, ["--app", "--manifest"]);
    const app = await resolveApp(opts["--app"], callApi);
    const result = await callApi("notifications/enable", "POST", {
      appId: app.appId,
      ...(readLocalManifest(opts["--manifest"], app, cwd) ?? {}),
    });
    if (result?.status !== "enabled") {
      process.exitCode = 1;
      const lines = ["Notifications could not be enabled — action required:"];
      for (const e of result?.errors || []) {
        lines.push(`- [${e.platform}] ${e.title}: ${e.message}`);
        if (e.connectUrl) lines.push(`  Connect link: ${e.connectUrl}`);
        if (e.connectUrlError) lines.push(`  Link note: ${e.connectUrlError}`);
        if (e.cliCommand) lines.push(`  CLI: ${e.cliCommand}`);
      }
      logError(lines.join("\n"));
    }
    return output(result);
  }
  throw new Error(
    `Unknown notifications subcommand "${sub}". Choose status, enable, disable, connect-google or connect-apns.`,
  );
}
