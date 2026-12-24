import { describe, expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);

describe("v2/health", () => {
  test("check returns ok: true", async () => {
    const t = convexTest(schema, modules);
    expect(await t.query(api.v2.health.check, {})).toEqual({ ok: true });
  });
});
