import { afterEach, expect, mock, test } from "bun:test";
import { callback } from "../convex/connections/callback";

const site = "https://disposabl.test";
const state = crypto.randomUUID();
const save = mock(async () => null);
const ctx = {
  runMutation: (fn, args) => (args.stateHash ? { flowId: "flow", userId: "user" } : save(fn, args)),
};
const original = { ...process.env };
const originalFetch = globalThis.fetch;

afterEach(() => {
  save.mockClear();
  globalThis.fetch = originalFetch;
  for (const key of ["CONVEX_SITE_URL", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"]) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

function github(params) {
  process.env.CONVEX_SITE_URL = site;
  process.env.GITHUB_CLIENT_ID = "client";
  process.env.GITHUB_CLIENT_SECRET = "secret";
  const url = `${site}/webhooks/connections/github?${params}`;
  return callback("github")._handler(ctx, new Request(url));
}

test("malformed callbacks cannot exchange a code", async () => {
  const request = mock(() => {
    throw new Error("Unexpected exchange");
  });
  globalThis.fetch = request;
  const query = `code=abc&state=${state}&installation_id=123`;
  expect((await github(query + "&state=other")).status).toBe(400);
  expect((await github(query + "x")).status).toBe(400);
  expect((await github(query + "&error=access_denied")).status).toBe(403);
  expect(request).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

test("GitHub update resumes authorization and preserves the selected organization", async () => {
  const redirect = await github(`setup_action=update&installation_id=123&state=${state}`);
  const location = new URL(redirect.headers.get("Location"));
  expect(location.origin + location.pathname).toBe("https://github.com/login/oauth/authorize");
  expect(location.searchParams.has("client_secret")).toBe(false);
  const installations = [111, 123].map((id) => ({
    id,
    app_slug: "disposabl-dev",
    suspended_at: null,
    account: { type: "Organization", login: "org" + id },
  }));
  globalThis.fetch = async (url) => {
    const path = new URL(String(url)).pathname;
    if (path === "/login/oauth/access_token") return Response.json({ access_token: "token" });
    if (path === "/user/installations") return Response.json({ installations, total_count: 2 });
    expect(path).toBe("/user/memberships/orgs/org123");
    return Response.json({ state: "active", role: "admin", user: { id: 12, login: "owner" } });
  };
  expect((await github(`code=abc&state=${state}`)).status).toBe(403);
  const result = await github(`code=abc&state=${location.searchParams.get("state")}`);
  expect(result.status).toBe(200);
  expect(save).toHaveBeenCalledTimes(1);
});
