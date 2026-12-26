import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

function parseFlags(tokens, allowed) {
  const result = {};
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const eq = token.indexOf("=");
    const name = eq > 0 ? token.slice(0, eq) : token;
    const spec = allowed[name];
    if (!spec) throw new Error(`Unknown option "${name}".`);
    if (spec === "boolean") {
      result[name] = eq > 0 ? token.slice(eq + 1) !== "false" : true;
    } else {
      const val = eq > 0 ? token.slice(eq + 1) : tokens[++i];
      if (val === undefined) throw new Error(`Option ${name} requires a value.`);
      result[name] = val;
    }
  }
  return result;
}

async function resolveApp(appRef, callApi) {
  const clean = appRef?.trim();
  if (!clean) throw new Error("Missing required option --app <slug|id>.");
  const apps = await callApi("apps/list", "GET", {});
  const list = Array.isArray(apps) ? apps : [];
  const match = list.find(
    (entry) =>
      entry?.app &&
      (entry.app.appId === clean || entry.app.slug?.toLowerCase() === clean.toLowerCase()),
  );
  if (!match?.app?.appId) {
    throw new Error(`Could not find app "${clean}". Run \`disposabl apps list\` to view your apps.`);
  }
  return match.app;
}

function readLocalManifestPlatforms(manifestPath, app, cwd) {
  const explicit = Boolean(manifestPath);
  const fullPath = resolve(cwd, manifestPath || "disposabl.json");
  if (!existsSync(fullPath)) {
    if (explicit) throw new Error(`Manifest file not found: ${fullPath}`);
    return undefined;
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(fullPath, "utf8"));
  } catch {
    if (explicit) throw new Error(`Invalid JSON in manifest file: ${fullPath}`);
    return undefined;
  }
  if (!explicit) {
    const slugLower = app.slug?.toLowerCase();
    const pkgLower = app.packageName?.toLowerCase();
    const scheme = typeof parsed?.scheme === "string" ? parsed.scheme.toLowerCase() : "";
    const id = typeof parsed?.id === "string" ? parsed.id.toLowerCase() : "";
    const androidId = typeof parsed?.androidId === "string" ? parsed.androidId.toLowerCase() : "";
    const name = typeof parsed?.name === "string" ? parsed.name.trim().toLowerCase() : "";
    const matchesTarget =
      (slugLower && scheme === slugLower) ||
      (pkgLower && (id === pkgLower || androidId === pkgLower)) ||
      (app.name && name === app.name.trim().toLowerCase());
    if (!matchesTarget) return undefined;
  }
  const platforms = Array.isArray(parsed?.platforms)
    ? parsed.platforms.filter((p) => typeof p === "string").map((p) => p.trim().toLowerCase())
    : [];
  return platforms.length ? platforms : undefined;
}

function formatRequirementErrors(result) {
  const lines = ["Notifications could not be enabled — action required:"];
  for (const err of result.errors || []) {
    lines.push(`- [${err.platform}] ${err.title}: ${err.message}`);
    if (err.connectUrl) lines.push(`  Connect link: ${err.connectUrl}`);
    if (err.connectUrlError) lines.push(`  Link note: ${err.connectUrlError}`);
    if (err.cliCommand) lines.push(`  CLI: ${err.cliCommand}`);
  }
  return lines.join("\n");
}

export async function runNotificationsCommand({
  bin,
  tail,
  showHelp,
  callApi,
  output,
  logError = (msg) => console.error(msg),
  cwd = process.cwd(),
}) {
  if (showHelp || !tail.length) {
    return console.log(
      [
        `Usage: ${bin} notifications <subcommand> [options]`,
        "",
        "Manage push notifications for your Disposabl apps.",
        "",
        "Subcommands:",
        "  status          --app <slug|id>                      Show notifications status (enabled/disabled) and requirements",
        "  enable          --app <slug|id> [--manifest <path>]  Check disposabl.json platforms and enable notifications",
        "  disable         --app <slug|id>                      Disable notifications for an app",
        "  connect-google                                       Get a Google Cloud OAuth connection link for Android push",
      ].join("\n"),
    );
  }

  const [sub, ...rest] = tail;

  if (sub === "connect-google") {
    if (rest.length) throw new Error(`Unexpected argument "${rest[0]}".`);
    const flow = await callApi("connections/startFlow", "POST", { provider: "googleCloud" });
    return output(flow);
  }

  if (sub === "status") {
    const opts = parseFlags(rest, { "--app": "string" });
    const app = await resolveApp(opts["--app"], callApi);
    return output(await callApi("notifications/status", "GET", { appId: app.appId }));
  }

  if (sub === "disable") {
    const opts = parseFlags(rest, { "--app": "string" });
    const app = await resolveApp(opts["--app"], callApi);
    return output(await callApi("notifications/disable", "POST", { appId: app.appId }));
  }

  if (sub === "enable") {
    const opts = parseFlags(rest, { "--app": "string", "--manifest": "string" });
    const app = await resolveApp(opts["--app"], callApi);
    const manifestPlatforms = readLocalManifestPlatforms(opts["--manifest"], app, cwd);
    const result = await callApi("notifications/enable", "POST", {
      appId: app.appId,
      ...(manifestPlatforms ? { manifestPlatforms } : {}),
    });
    if (result?.status !== "enabled") {
      process.exitCode = 1;
      logError(formatRequirementErrors(result));
    }
    return output(result);
  }

  throw new Error(
    `Unknown notifications subcommand "${sub}". Choose status, enable, disable or connect-google.`,
  );
}
