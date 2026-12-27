import { buildApnsSavePayload, parseFlags, readLocalFile, resolveApp } from "./notifications.mjs";

const googleCreds = (opts) => {
  const file = opts["--file"] ? readLocalFile(opts["--file"]) : null;
  return {
    ...(file ? { clientSecretJson: file.content } : {}),
    ...(opts["--client-id"] ? { clientId: opts["--client-id"] } : {}),
    ...(opts["--client-secret"] ? { clientSecret: opts["--client-secret"] } : {}),
  };
};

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
        "  connect-apns   --key <AuthKey_*.p8> [--team <TEAM_ID>] [--key-id <ID>] [--env <both|production|sandbox>]",
        "  connect-google [--file <client_secret.json>] [--client-id <ID> --client-secret <SECRET>]",
        "  connections    Show saved account-level Apple/Google sign-in defaults",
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
    const o = parseFlags(rest, ["--key", "--team", "--team-id", "--key-id"]);
    const file = o["--key"] ? readLocalFile(o["--key"]) : null;
    const teamId = o["--team"] || o["--team-id"];
    return output(
      await callApi("connections/save", "POST", {
        appleAuth: {
          ...(teamId ? { teamId } : {}),
          ...(o["--key-id"] ? { keyId: o["--key-id"] } : {}),
          ...(file ? { privateKey: file.content, fileName: file.fileName } : {}),
        },
      }),
    );
  }
  if (sub === "connect-apns")
    return output(await callApi("connections/save", "POST", { apns: buildApnsSavePayload(rest) }));
  if (sub === "connect-google")
    return output(
      await callApi("connections/save", "POST", {
        googleAuth: googleCreds(parseFlags(rest, ["--file", "--client-id", "--client-secret"])),
      }),
    );
  if (sub === "status") {
    const { appId } = await resolveApp(parseFlags(rest, ["--app"])["--app"], callApi);
    return output(await callApi("connections/getApp", "GET", { appId }));
  }

  if (sub === "enable" || sub === "disable") {
    const [provider, ...flagTokens] = rest;
    if (provider !== "apple" && provider !== "google")
      throw new Error(
        `Choose provider "apple" or "google": ${bin} auth ${sub} <apple|google> --app <slug|id>`,
      );
    const opts = parseFlags(flagTokens, {
      "--app": "string",
      "--services-id": "string",
      "--file": "string",
      "--client-id": "string",
      "--client-secret": "string",
      "--account": "boolean",
      "--no-sync": "boolean",
    });
    const { appId } = await resolveApp(opts["--app"], callApi);
    const sync = !opts["--no-sync"];

    let body;
    if (sub === "disable") {
      body = {
        appId,
        [provider === "apple" ? "appleAuthDisabled" : "googleAuthDisabled"]: true,
        sync,
      };
    } else if (provider === "apple") {
      // Sequential requests so CLI key rotation never races.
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
    } else {
      const creds = opts["--account"] ? {} : googleCreds(opts);
      if (Object.keys(creds).length) {
        body = { appId, googleAuthDisabled: false, googleAuth: creds, sync };
      } else if (opts["--account"]) {
        if (!(await callApi("connections/get", "GET", {}))?.googleAuth) {
          throw new Error(
            `No account-level Google OAuth client saved. Run \`${bin} auth connect-google\` first, or pass --file / --client-id and --client-secret.`,
          );
        }
        body = { appId, googleAuthDisabled: false, googleAuth: null, sync };
      } else {
        const current = await callApi("connections/getApp", "GET", { appId });
        const account = await callApi("connections/get", "GET", {});
        if (current?.googleAuth?.source === "app")
          body = { appId, googleAuthDisabled: false, sync };
        else if (account?.googleAuth)
          body = { appId, googleAuthDisabled: false, googleAuth: null, sync };
        else
          throw new Error(
            `No Google OAuth credentials configured for this app or account. Run \`${bin} auth connect-google\` or pass --file / --client-id and --client-secret.`,
          );
      }
    }

    const result = await callApi("connections/setApp", "POST", body);
    const settings = await callApi("connections/getApp", "GET", { appId });
    if (
      sub === "enable" &&
      !(provider === "apple" ? settings?.appleAuth?.ready : settings?.googleAuth?.ready)
    ) {
      throw new Error(
        provider === "apple"
          ? "Sign in with Apple is still incomplete. Provide --services-id and ensure account Apple Sign-In credentials are saved."
          : "Sign in with Google is still incomplete. Configure account Google OAuth or pass --file / --client-id and --client-secret.",
      );
    }
    return output({ ...result, ...settings });
  }

  throw new Error(
    `Unknown auth subcommand "${sub}". Choose connect-apple, connect-apns, connect-google, connections, enable, disable or status.`,
  );
}
