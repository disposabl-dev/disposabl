import { afterEach, expect, test } from "bun:test";
import { getFunctionName } from "convex/server";
import { provision } from "../convex/apps/provision";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const github = { owner: "team", installationId: "1", member: { login: "owner", id: 42 } };
const connections = { github, githubToken: "jwt", convex: { teamId: 7 }, convexToken: "token" };
const args = { userId: "user", name: "Demo", platforms: ["web"] };

function setup(conflict) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/access_tokens")) return Response.json({ token: "installation" });
    if (path.endsWith("/memberships/owner"))
      return Response.json({ role: "admin", state: "active", user: github.member });
    const body = JSON.parse(init.body);
    if (path === "/orgs/team/repos") {
      calls.push(["github", body.name]);
      expect(body.private).toBe(true);
      if (body.name === "demo") return Response.json({ errors: [conflict] }, { status: 422 });
      return Response.json(
        { name: body.name, private: true, id: 10, owner: { login: "team" } },
        { status: 201 },
      );
    }
    expect(path).toBe("/v1/teams/7/create_project");
    calls.push(["convex", body.projectName]);
    return Response.json({ id: 20 });
  };
  const ctx = {
    runMutation: async (fn, data) => {
      switch (getFunctionName(fn)) {
        case "apps/internal:reserve":
          return { id: "reservation", slug: data.from === 1 ? "demo" : "demo-2", next: data.from + 1 };
        case "apps/internal:saveRepository":
          expect(data.githubRepositoryId).toBe(10);
          break;
        case "apps/internal:create":
          expect(data.convexProjectId).toBe(20);
          return "app";
        case "apps/internal:release":
          break;
        default:
          throw new Error("Unexpected mutation");
      }
    },
  };
  return { ctx, calls };
}

test("only a name collision advances the slug, and Convex receives the GitHub winner", async () => {
  const { ctx, calls } = setup({
    field: "name",
    code: "custom",
    message: "name already exists on this account",
  });
  expect(await provision(ctx, connections, args)).toBe("app");
  expect(calls).toEqual([
    ["github", "demo"],
    ["github", "demo-2"],
    ["convex", "demo-2"],
  ]);
});

test("other GitHub validation failures stop before Convex", async () => {
  const { ctx, calls } = setup({ field: "name", code: "invalid" });
  await expect(provision(ctx, connections, args)).rejects.toThrow("GitHub");
  expect(calls).toEqual([["github", "demo"]]);
});
