import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";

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

function readLocalFile(filePath) {
  const full = resolve(filePath);
  return { fileName: basename(full), content: readFileSync(full, "utf8") };
}

async function resolveAppId(appRef, callApi) {
  const clean = appRef?.trim();
  if (!clean) throw new Error("Missing required option --app <slug|id>.");
  const apps = await callApi("apps/internal/list", "GET", {});
  const list = Array.isArray(apps) ? apps : [];
  const match = list.find(
    (a) => a && (a._id === clean || a.slug?.toLowerCase() === clean.toLowerCase()),
  );
  if (!match?._id) {
    throw new Error(`Could not find app "${clean}". Run \`disposabl apps list\` to view your apps.`);
  }
  return match._id;
}

export async function runAuthSetupCommand({ bin, tail, showHelp, callApi, output }) {
  if (showHelp || !tail.length) {
    return console.log(
      [
        `Usage: ${bin} auth <subcommand> [options]`,
        "",
        "Manage account-level sign-in defaults (Connections) and per-app sign-in providers (App Settings).",
        "",
        "Account Connections (configure once, reuse across all apps):",
        "  connect-apple  --key <AuthKey_*.p8> [--team <TEAM_ID>] [--key-id <ID>] [--services-id <ID>]",
        "  connect-google [--file <client_secret.json>] [--client-id <ID> --client-secret <SECRET>]",
        "  connections    Show saved account-level Apple/Google sign-in defaults",
        "",
        "App Settings (sync directly to an app's Convex deployment):",
        "  enable apple   --app <slug|id> [--services-id <ID>]",
        "  enable google  --app <slug|id> [--account | --file <client_secret.json> | --client-id <ID> --client-secret <SECRET>]",
        "  disable <apple|google> --app <slug|id>",
        "  status         --app <slug|id> [--live]",
      ].join("\n"),
    );
  }

  const [sub, ...rest] = tail;

  if (sub === "connections") {
    if (rest.length) throw new Error(`Unexpected argument "${rest[0]}".`);
    return output(await callApi("connections/auth/detailsForUser", "GET", {}));
  }

  if (sub === "connect-apple") {
    const opts = parseFlags(rest, {
      "--key": "string",
      "--team": "string",
      "--team-id": "string",
      "--key-id": "string",
      "--services-id": "string",
      "--default-services-id": "string",
    });
    const file = opts["--key"] ? readLocalFile(opts["--key"]) : null;
    const args = {
      ...(opts["--team"] || opts["--team-id"] ? { teamId: opts["--team"] || opts["--team-id"] } : {}),
      ...(opts["--key-id"] ? { keyId: opts["--key-id"] } : {}),
      ...(file ? { privateKey: file.content, fileName: file.fileName } : {}),
      ...(opts["--services-id"] || opts["--default-services-id"]
        ? { defaultServicesId: opts["--services-id"] || opts["--default-services-id"] }
        : {}),
    };
    return output(await callApi("connections/auth/saveAppleAuthForUser", "POST", args));
  }

  if (sub === "connect-google") {
    const opts = parseFlags(rest, {
      "--file": "string",
      "--client-id": "string",
      "--client-secret": "string",
    });
    const file = opts["--file"] ? readLocalFile(opts["--file"]) : null;
    const args = {
      ...(file ? { clientSecretJson: file.content } : {}),
      ...(opts["--client-id"] ? { clientId: opts["--client-id"] } : {}),
      ...(opts["--client-secret"] ? { clientSecret: opts["--client-secret"] } : {}),
    };
    return output(await callApi("connections/auth/saveGoogleAuthForUser", "POST", args));
  }

  if (sub === "enable" || sub === "disable") {
    const [provider, ...flagTokens] = rest;
    if (provider !== "apple" && provider !== "google") {
      throw new Error(`Choose provider "apple" or "google": ${bin} auth ${sub} <apple|google> --app <slug|id>`);
    }
    const opts = parseFlags(flagTokens, {
      "--app": "string",
      "--services-id": "string",
      "--file": "string",
      "--client-id": "string",
      "--client-secret": "string",
      "--account": "boolean",
      "--no-sync": "boolean",
    });
    const appId = await resolveAppId(opts["--app"], callApi);
    const file = opts["--file"] ? readLocalFile(opts["--file"]) : null;
    const hasCustomGoogle = Boolean(file || opts["--client-id"] || opts["--client-secret"]);
    const args = {
      appId,
      provider,
      enabled: sub === "enable",
      ...(opts["--services-id"] ? { servicesId: opts["--services-id"] } : {}),
      ...(provider === "google"
        ? { googleMode: opts["--account"] ? "account" : hasCustomGoogle ? "custom" : "account" }
        : {}),
      ...(file ? { clientSecretJson: file.content } : {}),
      ...(opts["--client-id"] ? { clientId: opts["--client-id"] } : {}),
      ...(opts["--client-secret"] ? { clientSecret: opts["--client-secret"] } : {}),
      ...(opts["--no-sync"] ? { sync: false } : {}),
    };
    const result = await callApi("apps/settings/configureAuthForUser", "POST", args);
    const settings = await callApi("apps/settings/getForUser", "GET", { appId });
    return output({ ...result, callbacks: settings?.callbacks });
  }

  if (sub === "status") {
    const opts = parseFlags(rest, { "--app": "string", "--live": "boolean" });
    const appId = await resolveAppId(opts["--app"], callApi);
    const settings = await callApi("apps/settings/getForUser", "GET", { appId });
    if (opts["--live"]) {
      const live = await callApi("apps/settings/checkLiveAuthForUser", "POST", { appId });
      return output({ ...settings, live });
    }
    return output(settings);
  }

  throw new Error(
    `Unknown auth subcommand "${sub}". Choose connect-apple, connect-google, connections, enable, disable or status.`,
  );
}
