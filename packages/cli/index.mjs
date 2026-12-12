#!/usr/bin/env node
import { Command, InvalidArgumentError } from "commander";
import { apiOrigin, createClient } from "@disposabl/sdk";
import { keys, login, logout, sessionToken } from "./auth.mjs";
import pkg from "./package.json" with { type: "json" };

const program = new Command("disposabl")
  .version(pkg.version)
  .description("Manage Disposabl apps and agents")
  .option("--origin <url>", "Disposabl API origin", process.env.DISPOSABL_API_ORIGIN);

const origin = () => apiOrigin(program.opts().origin);
const output = result => console.log(JSON.stringify(result, null, 2));
const csv = value => value.split(",").map(item => item.trim());
function integer(value) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new InvalidArgumentError("Expected a nonnegative integer.");
  }
  return Number(value);
}

function run(action) {
  return async options => {
    const baseUrl = origin();
    const client = createClient({ baseUrl, auth: process.env.DISPOSABL_API_KEY || await sessionToken(baseUrl) });
    output(await action(client, options));
  };
}

function paged(command) {
  return command.option("--limit <number>", "Page size, 1–100", integer).option("--cursor <cursor>", "Continuation cursor");
}

program.command("login").description("Sign in with a password from the terminal or stdin")
  .requiredOption("--username <name>").action(async ({ username }) => output(await login(origin(), username)));
program.command("logout").description("Revoke the saved session")
  .action(async () => output(await logout(origin())));

const key = program.command("keys").description("Manage personal API keys with the saved login");
key.command("create").description("Print a new API key once").requiredOption("--name <name>")
  .action(async options => output(await keys(origin(), "action", "createApiKey", options)));
key.command("list").action(async () => {
  const grants = await keys(origin(), "query", "listConnections", {});
  output(grants.filter(grant => grant.kind === "apiKey"));
});
key.command("revoke").requiredOption("--id <id>")
  .action(async options => output(await keys(origin(), "mutation", "revokeConnection", options)));

const connections = program.command("connections").description("Manage GitHub and Convex connections");
connections.command("get").action(run(client => client.connections.get()));
connections.command("save").description("Verify GITHUB_TOKEN and CONVEX_ACCESS_TOKEN and save connections")
  .requiredOption("--github-owner <owner>").requiredOption("--convex-team-id <id>", "Convex team ID", integer)
  .action(run((client, options) => {
    const { GITHUB_TOKEN: githubToken, CONVEX_ACCESS_TOKEN: convexToken } = process.env;
    if (!githubToken || !convexToken) throw new Error("Set GITHUB_TOKEN and CONVEX_ACCESS_TOKEN.");
    return client.connections.save({ ...options, githubToken, convexToken });
  }));

const apps = program.command("apps").description("Provision and inspect apps");
apps.command("create").requiredOption("--name <name>")
  .option("--platforms <list>", "Comma-separated web,ios,android,macos,api,mcp", csv)
  .option("--features <list>", "Comma-separated authentication,payments or none", value => value === "none" ? [] : csv(value))
  .action(run((client, options) => client.apps.create(options)));
paged(apps.command("list")).action(run((client, options) => client.apps.list(options)));
apps.command("get").requiredOption("--app-id <id>").action(run((client, options) => client.apps.get(options)));
apps.command("retry-provisioning").requiredOption("--app-id <id>")
  .action(run((client, options) => client.apps.retryProvisioning(options)));
apps.command("delete").requiredOption("--app-id <id>")
  .requiredOption("--yes", "Permanently delete the app, repository and Convex project")
  .action(run((client, { appId }) => client.apps.delete({ appId })));

for (const resource of ["preview", "deployment"]) {
  const group = program.command(`${resource}s`).description(`Inspect GitHub-reported ${resource}s`);
  group.command("get").requiredOption(`--${resource}-id <id>`)
    .action(run((client, options) => client[`${resource}s`].get(options)));
  paged(group.command("list").requiredOption("--app-id <id>"))
    .action(run((client, options) => client[`${resource}s`].list(options)));
}

const agent = program.command("agent").description("Start and continue agents");
agent.command("send").requiredOption("--prompt <text>").option("--agent-id <id>", "Continue this agent")
  .action(run((client, options) => client.agents.send(options)));
paged(agent.command("list")).action(run((client, options) => client.agents.list(options)));
agent.command("get").requiredOption("--agent-id <id>").action(run((client, options) => client.agents.get(options)));
paged(agent.command("messages").requiredOption("--agent-id <id>"))
  .action(run((client, options) => client.agents.messages(options)));
agent.command("stop").requiredOption("--agent-id <id>").requiredOption("--order <number>", "Order from send", integer)
  .action(run((client, options) => client.agents.stop(options)));

try {
  await program.parseAsync();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
