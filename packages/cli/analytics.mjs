import { parseFlags, resolveApp } from "./notifications.mjs";

function parseProjectId(raw) {
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid --project-id "${raw}". Must be a positive integer.`);
  }
  return parsed;
}

export async function runAnalyticsCommand({
  bin,
  tail,
  showHelp,
  callApi,
  output,
  logError = (m) => console.error(m),
}) {
  if (showHelp || !tail.length) {
    return console.log(
      [
        `Usage: ${bin} analytics <subcommand> [options]`,
        "",
        "Subcommands:",
        "  status            --app <slug|id>                                                Show PostHog analytics and Convex stream status",
        "  enable            --app <slug|id> [--project-id <id>] [--personal-api-key <key> | --clear-personal-api-key] Enable PostHog analytics on a new or live app",
        "  disable           --app <slug|id>                                                Disable PostHog analytics on an app",
        "  sync              --app <slug|id>                                                Re-sync PostHog secrets & Convex Pro log/error streams",
        "  projects          --app <slug|id>                                                List existing PostHog projects in your connected org",
        "  connect-posthog                                                                  Get a PostHog OAuth link (works with US & EU Cloud)",
      ].join("\n"),
    );
  }

  const [sub, ...rest] = tail;
  if (sub === "connect-posthog") {
    if (rest.length) throw new Error(`Unexpected argument "${rest[0]}".`);
    return output(await callApi("connections/startFlow", "POST", { provider: "posthog" }));
  }

  if (sub === "status") {
    const app = await resolveApp(parseFlags(rest, ["--app"])["--app"], callApi);
    return output(await callApi("analytics/status", "GET", { appId: app.appId }));
  }

  if (sub === "disable") {
    const app = await resolveApp(parseFlags(rest, ["--app"])["--app"], callApi);
    const result = await callApi("analytics/disable", "POST", { appId: app.appId });
    if (result?.error) {
      process.exitCode = 1;
      logError(`PostHog disable error: ${result.error.title} — ${result.error.message}`);
    }
    return output(result);
  }

  if (sub === "sync") {
    const app = await resolveApp(parseFlags(rest, ["--app"])["--app"], callApi);
    const result = await callApi("analytics/syncIntegrations", "POST", { appId: app.appId });
    if (result?.error) {
      process.exitCode = 1;
      logError(`PostHog sync error: ${result.error.title} — ${result.error.message}`);
    } else if (result?.convexIntegrations?.status === "failed") {
      process.exitCode = 1;
      logError(
        `Convex PostHog stream sync failed: ${result.convexIntegrations.note || "could not update Convex Pro integrations."}`,
      );
    }
    return output(result);
  }

  if (sub === "projects") {
    const app = await resolveApp(parseFlags(rest, ["--app"])["--app"], callApi);
    return output(await callApi("analytics/listProjects", "POST", { appId: app.appId }));
  }

  if (sub === "enable") {
    const opts = parseFlags(rest, {
      "--app": "string",
      "--project-id": "string",
      "--personal-api-key": "string",
      "--clear-personal-api-key": "boolean",
    });
    const app = await resolveApp(opts["--app"], callApi);
    const projectId = parseProjectId(opts["--project-id"]);
    if (opts["--personal-api-key"] && opts["--clear-personal-api-key"]) {
      throw new Error("Cannot combine --personal-api-key and --clear-personal-api-key.");
    }
    const personalApiKey = opts["--clear-personal-api-key"]
      ? null
      : opts["--personal-api-key"] !== undefined
        ? opts["--personal-api-key"]
        : undefined;

    const result = await callApi("analytics/enable", "POST", {
      appId: app.appId,
      ...(projectId !== undefined ? { projectId } : {}),
      ...(personalApiKey !== undefined ? { personalApiKey } : {}),
    });

    if (result?.error || result?.status !== "enabled") {
      process.exitCode = 1;
      const err = result?.error;
      const lines = ["Analytics could not be enabled — action required:"];
      if (err) {
        lines.push(`- ${err.title}: ${err.message}`);
        if (err.connectUrl) lines.push(`  Connect link: ${err.connectUrl}`);
        if (err.connectUrlError) lines.push(`  Link note: ${err.connectUrlError}`);
        if (err.billingUrl) lines.push(`  PostHog billing: ${err.billingUrl}`);
        if (Array.isArray(err.existingProjects) && err.existingProjects.length) {
          lines.push("  Existing PostHog projects you can link:");
          for (const proj of err.existingProjects) {
            lines.push(`    - #${proj.id}: ${proj.name}`);
          }
        }
        if (err.cliCommand) lines.push(`  CLI: ${err.cliCommand}`);
      }
      logError(lines.join("\n"));
    }
    return output(result);
  }

  throw new Error(
    `Unknown analytics subcommand "${sub}". Choose status, enable, disable, sync, projects or connect-posthog.`,
  );
}
