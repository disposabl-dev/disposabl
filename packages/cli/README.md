# Disposabl CLI

Install with `npm install --global @disposabl/cli` on Node.js 22.12 or newer. Commands write JSON to stdout.

```sh
disposabl login --username YOUR_USERNAME
disposabl connections get
# Set GITHUB_TOKEN and CONVEX_ACCESS_TOKEN before saving your connections.
disposabl connections save --github-owner OWNER --convex-team-id 123
disposabl apps create --name "Field Notes" --platforms web,ios --features authentication
disposabl apps get --app-id APP_ID
```

For managed apps, install the Disposabl GitHub App with organization member read access. Use an active organization owner's GitHub token with membership read access and a Convex team token for the selected team. The service checks the GitHub token once and stores the Convex team token encrypted. It checks the owner's membership again before creating or deleting repositories.

Login reads the password from a hidden prompt or stdin. The CLI saves an owner-only session per origin and renews it automatically. Run `disposabl logout` to revoke the saved session. To change the target, set `DISPOSABL_API_ORIGIN` or pass `--origin`. Use HTTPS or a local loopback URL.

Personal API keys grant full account access, including app deletion. For automation, run `disposabl keys create --name ci` with a saved login and store the returned `apiKey` securely. It is shown once. Set `DISPOSABL_API_KEY` to use it for service requests. Manage keys with `disposabl keys list` and `disposabl keys revoke --id KEY_ID` using the saved login.

App creation returns an ID immediately. Use `apps get` to check provisioning. GitHub Actions reports deployment status through OIDC. Branch builds get a preview, and production builds on main have no preview.

```sh
disposabl previews list --app-id APP_ID
disposabl deployments list --app-id APP_ID
disposabl agent send --prompt "Plan a notes app"
disposabl agent messages --agent-id AGENT_ID
disposabl agent send --agent-id AGENT_ID --prompt "Add tags"
disposabl agent stop --agent-id AGENT_ID --order ORDER_FROM_SEND
```

Use `--limit` and `--cursor` for pagination. Run `disposabl --help` or add `--help` to a command for its options.
