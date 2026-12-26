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
  return match.app.appId;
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
        "  connect-apple  --key <AuthKey_*.p8> [--team <TEAM_ID>] [--key-id <ID>]",
        "  connect-apns   --key <AuthKey_*.p8> --team <TEAM_ID> [--key-id <ID>] [--env <both|production|sandbox>]",
        "  connect-google [--file <client_secret.json>] [--client-id <ID> --client-secret <SECRET>]",
        "  connections    Show saved account-level Apple/APNs/Google connections",
        "",
        "App Settings (sync directly to an app's Convex deployment):",
        "  enable apple   --app <slug|id> --services-id <ID> [--no-sync]",
        "  enable google  --app <slug|id> [--account | --file <client_secret.json> | --client-id <ID> --client-secret <SECRET>] [--no-sync]",
        "  disable <apple|google> --app <slug|id> [--no-sync]",
        "  status         --app <slug|id>",
      ].join("\n"),
    );
  }

  const [sub, ...rest] = tail;

  if (sub === "connections") {
    if (rest.length) throw new Error(`Unexpected argument "${rest[0]}".`);
    return output(await callApi("connections/get", "GET", {}));
  }

  if (sub === "connect-apple") {
    const opts = parseFlags(rest, {
      "--key": "string",
      "--team": "string",
      "--team-id": "string",
      "--key-id": "string",
    });
    const file = opts["--key"] ? readLocalFile(opts["--key"]) : null;
    const appleAuth = {
      ...(opts["--team"] || opts["--team-id"] ? { teamId: opts["--team"] || opts["--team-id"] } : {}),
      ...(opts["--key-id"] ? { keyId: opts["--key-id"] } : {}),
      ...(file ? { privateKey: file.content, fileName: file.fileName } : {}),
    };
    return output(await callApi("connections/save", "POST", { appleAuth }));
  }

  if (sub === "connect-apns") {
    const opts = parseFlags(rest, {
      "--key": "string",
      "--team": "string",
      "--team-id": "string",
      "--key-id": "string",
      "--env": "string",
      "--environment": "string",
    });
    const teamId = opts["--team"] || opts["--team-id"];
    const rawEnv = opts["--env"] ?? opts["--environment"];
    let environment;
    if (rawEnv !== undefined) {
      const normalized = rawEnv.trim().toLowerCase();
      if (normalized !== "both" && normalized !== "production" && normalized !== "sandbox") {
        throw new Error(`Invalid APNs environment "${rawEnv}". Choose both, production, or sandbox.`);
      }
      environment = normalized;
    }
    const file = opts["--key"] ? readLocalFile(opts["--key"]) : null;
    if (!teamId && !opts["--key-id"] && !file) {
      throw new Error(
        `Missing APNs credentials. Usage: ${bin} auth connect-apns --key <AuthKey_*.p8> --team <TEAM_ID> [--key-id <ID>] [--env <both|production|sandbox>]`,
      );
    }
    const apns = {
      ...(teamId ? { teamId } : {}),
      ...(opts["--key-id"] ? { keyId: opts["--key-id"] } : {}),
      ...(file ? { privateKey: file.content, fileName: file.fileName } : {}),
      ...(environment ? { environment } : {}),
    };
    return output(await callApi("connections/save", "POST", { apns }));
  }

  if (sub === "connect-google") {
    const opts = parseFlags(rest, {
      "--file": "string",
      "--client-id": "string",
      "--client-secret": "string",
    });
    const file = opts["--file"] ? readLocalFile(opts["--file"]) : null;
    const googleAuth = {
      ...(file ? { clientSecretJson: file.content } : {}),
      ...(opts["--client-id"] ? { clientId: opts["--client-id"] } : {}),
      ...(opts["--client-secret"] ? { clientSecret: opts["--client-secret"] } : {}),
    };
    return output(await callApi("connections/save", "POST", { googleAuth }));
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
    const sync = !opts["--no-sync"];

    let body;
    if (provider === "apple") {
      if (sub === "disable") {
        body = { appId, appleAuthDisabled: true, sync };
      } else {
        // Run sequentially so CLI key rotation never races across parallel requests.
        const current = await callApi("connections/getApp", "GET", { appId });
        const account = await callApi("connections/get", "GET", {});
        if (!account?.appleAuth && current?.appleAuth?.source !== "app") {
          throw new Error(
            `No Sign in with Apple key saved for this app or account. Run \`${bin} auth connect-apple --key <AuthKey_*.p8> --team <TEAM_ID>\` first.`,
          );
        }
        if (!opts["--services-id"] && !current?.appleAuth?.servicesId) {
          throw new Error(
            `Apple Services ID is required. Pass --services-id <ID>, e.g. \`${bin} auth enable apple --app ${opts["--app"]} --services-id dev.example.auth\`.`,
          );
        }
        body = {
          appId,
          appleAuthDisabled: false,
          ...(opts["--services-id"] ? { appleAuth: { servicesId: opts["--services-id"] } } : {}),
          sync,
        };
      }
    } else if (sub === "disable") {
      body = { appId, googleAuthDisabled: true, sync };
    } else {
      const file = opts["--file"] ? readLocalFile(opts["--file"]) : null;
      const hasCustom = !opts["--account"] && Boolean(file || opts["--client-id"] || opts["--client-secret"]);
      if (hasCustom) {
        body = {
          appId,
          googleAuthDisabled: false,
          googleAuth: {
            ...(file ? { clientSecretJson: file.content } : {}),
            ...(opts["--client-id"] ? { clientId: opts["--client-id"] } : {}),
            ...(opts["--client-secret"] ? { clientSecret: opts["--client-secret"] } : {}),
          },
          sync,
        };
      } else if (opts["--account"]) {
        const account = await callApi("connections/get", "GET", {});
        if (!account?.googleAuth) {
          throw new Error(
            `No account-level Google OAuth client saved. Run \`${bin} auth connect-google\` first, or pass --file / --client-id and --client-secret.`,
          );
        }
        body = { appId, googleAuthDisabled: false, googleAuth: null, sync };
      } else {
        // Run sequentially so CLI key rotation never races across parallel requests.
        const current = await callApi("connections/getApp", "GET", { appId });
        const account = await callApi("connections/get", "GET", {});
        if (current?.googleAuth?.source === "app") {
          body = { appId, googleAuthDisabled: false, sync };
        } else if (account?.googleAuth) {
          body = { appId, googleAuthDisabled: false, googleAuth: null, sync };
        } else {
          throw new Error(
            `No Google OAuth credentials configured for this app or account. Run \`${bin} auth connect-google\` or pass --file / --client-id and --client-secret.`,
          );
        }
      }
    }

    const result = await callApi("connections/setApp", "POST", body);
    const settings = await callApi("connections/getApp", "GET", { appId });
    if (sub === "enable") {
      const ready = provider === "apple" ? settings?.appleAuth?.ready : settings?.googleAuth?.ready;
      if (!ready) {
        throw new Error(
          provider === "apple"
            ? "Sign in with Apple is still incomplete. Provide --services-id and ensure account Apple Sign-In credentials are saved."
            : "Sign in with Google is still incomplete. Configure account Google OAuth or pass --file / --client-id and --client-secret.",
        );
      }
    }
    return output({ ...result, ...settings });
  }

  if (sub === "status") {
    const opts = parseFlags(rest, { "--app": "string" });
    const appId = await resolveAppId(opts["--app"], callApi);
    return output(await callApi("connections/getApp", "GET", { appId }));
  }

  throw new Error(
    `Unknown auth subcommand "${sub}". Choose connect-apple, connect-apns, connect-google, connections, enable, disable or status.`,
  );
}
