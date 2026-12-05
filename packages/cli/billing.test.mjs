import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkoutArguments, stripeCheckoutUrl } from "./billing.mjs";

const cli = fileURLToPath(new URL("index.mjs", import.meta.url));

function endpoint(properties, required) {
  return {
    post: {
      requestBody: { content: { "application/json": { schema: { properties, required } } } },
    },
  };
}

test("a blocked CLI prompt prints direct checkout and stays unsent", async t => {
  const calls = [];
  const schema = {
    paths: {
      "/api/agent/sendMessage": endpoint({ prompt: { type: "string" } }, ["prompt"]),
      "/api/billing/checkout": endpoint(
        { offer: { type: "string" }, amountCents: { type: "number" }, requestId: { type: "string" } },
        ["offer", "requestId"],
      ),
    },
  };
  const server = createServer(async (request, response) => {
    if (request.url === "/openapi.json") return response.end(JSON.stringify(schema));
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    calls.push({ path: request.url, body });
    if (request.url === "/api/agent/sendMessage") {
      response.writeHead(402);
      return response.end(JSON.stringify({ error: "BILLING_TOPUP" }));
    }
    return response.end(JSON.stringify({ url: "https://checkout.stripe.com/c/pay/cs_test_example" }));
  });
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const child = spawn(process.execPath, [
    cli, "--origin", `http://127.0.0.1:${server.address().port}`,
    "agent", "sendMessage", "--prompt", "Build an app", "--topup-amount", "12.75", "--no-browser",
  ], { env: { ...process.env, DISPOSABL_API_KEY: "fixture-only" } });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  const [exit] = await once(child, "close");
  assert.equal(exit, 2, stderr);
  assert.deepEqual(JSON.parse(stdout), {
    sent: false,
    reason: "BILLING_TOPUP",
    offer: "topup",
    amountCents: 1275,
    checkoutUrl: "https://checkout.stripe.com/c/pay/cs_test_example",
  });
  assert.deepEqual(calls.map(call => call.path), ["/api/agent/sendMessage", "/api/billing/checkout"]);
  assert.equal(calls[1].body.amountCents, 1275);
  assert.match(calls[1].body.requestId, /^[A-Za-z0-9_-]{43}$/);
});

test("billing options preserve a plan choice and reject an invalid amount or checkout host", () => {
  assert.equal(checkoutArguments("BILLING_SUBSCRIBE", { billingPlan: "factory" }).offer, "factory");
  assert.throws(() => checkoutArguments("BILLING_TOPUP", { topupAmount: "4.99" }), /minimum/);
  assert.throws(() => stripeCheckoutUrl("https://checkout.stripe.com.example.org/checkout"), /valid Stripe/);
});
