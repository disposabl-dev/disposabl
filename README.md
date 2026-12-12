<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <img alt="Disposabl" src="assets/logo-light.svg" width="160">
  </picture>
</p>

<h1 align="center">Make your own software.</h1>

## Development

Install Bun, Node.js and the One CLI, then run `bun install` at the repository root.
If you need to select a Convex deployment, run `bun run --cwd packages/backend dev`
once and stop it after setup.

| Root command           | What it runs                                                |
| ---------------------- | ----------------------------------------------------------- |
| `bun run dev`          | One on an available port and all workspace dev servers      |
| `bun check`            | One checks and workspace `check` and `typecheck` scripts    |
| `bun lint`             | Workspace linters                                           |
| `bun typecheck`        | Workspace type checks                                       |
| `bun run test`         | Package tests in dependency order                           |
| `bun run build`        | Workspace builds and the One web export                     |
| `bun format`           | Prettier on the root and One app, plus workspace formatters |
| `bun run format:check` | Read-only formatting checks                                 |

Add a matching script to any workspace under `apps/*` or `packages/*` to join a command.
One (`apps/app`) uses separate Turbo tasks and its own lockfile to keep native dependency
patches isolated from the backend.

For development, One uses `VITE_CONVEX_URL` from the shell or app environment, then
`CONVEX_URL` from `packages/backend/.env.local`, then the dev URL in `apps/app/.env.example`.
Set `ONE_PORT` to use a fixed port. Set `VITE_CONVEX_URL` explicitly for a web export
that should target a specific deployment.
