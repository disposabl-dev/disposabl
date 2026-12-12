# Disposabl SDK

Install with `npm install @disposabl/sdk`. The client uses the hosted Disposabl service by default. Create a personal API key with `disposabl keys create --name ci` after signing in with the CLI. Keep the key on the server.

```ts
import { createClient } from "@disposabl/sdk";

const client = createClient({ auth: process.env.DISPOSABL_API_KEY! });
const appId = await client.apps.create({ name: "Field Notes", platforms: ["web", "ios"] });
const app = await client.apps.get({ appId });
console.log(app?.provisioning?.status);

const { agentId } = await client.agents.send({ prompt: "Plan a notes app" });
const messages = await client.agents.messages({ agentId });
```

App creation requires saved GitHub and Convex connections. Provisioning and agent replies run asynchronously. Pass `agentId` on subsequent sends to continue the same conversation.

Read GitHub-reported builds with `client.previews.list({ appId })` and `client.deployments.list({ appId })`. List and message methods take `limit` (1–100, default 25) and `cursor`. When `isDone` is false, pass `continueCursor` as the next cursor.

Set `baseUrl` in `createClient` to use a different Disposabl HTTPS origin or loopback server. API errors throw `DisposablError` with the HTTP status and message.
