# Create a Disposabl app

Install Node.js 22.12 or later, Bun and [One](https://onestack.dev) 3.2.5. Create a local app in a new directory.

```sh
npx create-disposabl-app@latest my-app
cd my-app
bun run dev
```

Choose platforms and features at the prompts. For unattended setup, pass the app name and `--yes` to use the defaults for any omitted options.

```sh
bunx create-disposabl-app@latest shop --platforms web,ios,android,macos,api,mcp --features authentication,payments
npx create-disposabl-app@latest landing --features none --yes --no-install
```

- Web is always included. Authentication defaults on. Use `--features none` or `--features ""` for a public app.
- Payments, API and MCP automatically enable authentication. The generator writes the final selections to `disposabl.json` and includes only the selected integrations.
- `--no-install` (also `--skip-setup`) skips Bun installation of project dependencies. Run `bun install` in the project before development.
- Run `one check`, `one test` and `one export` in the project. Apple builds require macOS with Xcode. Android builds require Linux x86_64, JDK 17 and the Android SDK. See the generated README for platform commands.

## Accounts and checkout

For an authenticated app, `bun run dev` starts Convex and One. Choose a development deployment and create a username and password in the app. API and MCP users can issue and revoke personal API keys there.

For payments, create a paid subscription plan in Autumn test mode. Set `AUTUMN_SECRET_KEY` and `AUTUMN_PLAN_ID` on the Convex deployment, then sign in and start checkout. The starter opens hosted checkout. Check subscription status server-side before granting paid access.

## Deployments

Local generation requires no Disposabl login. It writes a GitHub Actions workflow for production on main and previews on other branches. Set repository secrets `CONVEX_DEPLOY_KEY` and `CONVEX_DEPLOY_KEY_PREVIEW` for your own Convex project. For a repository linked to Disposabl, configure the repository variable `DISPOSABL_RECEIVER_URL` to enable deployment reports.

To provision a separate managed GitHub repository and Convex project, use the Disposabl CLI with connected accounts.

```sh
disposabl apps create --name "My App" --platforms web,ios --features authentication
```

See `.agents/skills/disposabl/SKILL.md` or `.claude/skills/disposabl/SKILL.md` in the generated app for the workflow.

## Development

Run `npm test` in this package to rebuild the shared template assets and exercise the packed CLI offline. Set `CHECK_ONE=1` to install dependencies, run One checks and headless tests, and export representative apps.
