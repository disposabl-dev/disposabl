import { expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { convexTest } from "convex-test";
import { internal } from "../convex/_generated/api";
import { installationFor } from "../convex/apps/actions/githubRepo";
import { convexCredential } from "../convex/connections/verify";
import schema from "../convex/schema";

test("connections verify both provider identities, bind credentials to the owner and recheck membership", async () => {
  const t = convexTest(schema, {
    "./_generated/api.ts": () => import("../convex/_generated/api"),
    "./connections/internal.ts": () => import("../convex/connections/internal"),
    "./connections/verify.ts": () => import("../convex/connections/verify"),
  });
  const userId = await t.run(({ db }) => db.insert("users", {}));
  const args = { userId, githubOwner: "example", githubToken: "user-token", convexTeamId: 7, convexToken: "team-token" };
  const api = internal.connections.internal;
  const env = {
    DISPOSABL_GITHUB_APP_ID: "1",
    DISPOSABL_GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs8", format: "pem" }),
    CONNECTIONS_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  };
  const original = new Map(Object.keys(env).map(key => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  const owner = { role: "admin", state: "active", user: { id: 2, login: "member" } };
  let member = owner;
  let writes = 0;
  Object.assign(process.env, env);
  globalThis.fetch = async (url, init) => {
    switch (new URL(String(url)).pathname) {
      case "/v1/token_details": return Response.json({ type: "teamToken", teamId: 7 });
      case "/user/memberships/orgs/example": return Response.json(owner);
      case "/orgs/example/installation":
      case "/app/installations/9":
        return Response.json({ id: 9, account: { login: "example", type: "Organization" } });
      case "/app/installations/9/access_tokens":
        if (JSON.parse(String(init?.body)).permissions.administration) writes++;
        return Response.json({ token: "installation-token" });
      case "/orgs/example/memberships/member": return Response.json(member);
      default: throw Error("Unexpected provider request");
    }
  };
  try {
    await expect(t.action(api.save, { ...args, convexTeamId: 8 })).rejects.toThrow("team");
    member = { ...owner, role: "member" };
    await expect(t.action(api.save, args)).rejects.toThrow("owner");
    expect(await t.query(api.get, { userId })).toBeNull();
    member = owner;
    await t.action(api.save, args);
    expect(await t.query(api.get, { userId })).toEqual({ githubOwner: "example", convexTeamId: 7 });
    const row = await t.run(({ db }) => db.query("connections").unique());
    expect(JSON.stringify(row)).not.toContain("-token");
    const app = await t.run(async ({ db }) => db.get("apps", await db.insert("apps", { name: "Demo", slug: "demo", userId })));
    expect(convexCredential(app!, row).token).toBe(args.convexToken);
    const other = await t.run(({ db }) => db.insert("users", {}));
    expect(() => convexCredential({ ...app!, userId: other }, row)).toThrow("Reconnect");
    member = { ...owner, user: { ...owner.user, id: 3 } };
    await expect(installationFor("jwt", row!.github!)).rejects.toThrow("owner");
    expect(writes).toBe(0);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
