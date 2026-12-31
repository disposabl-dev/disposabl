import { expect, test } from "bun:test";
import { formatUpstreamProviderError, MODEL_ID } from "../convex/agent/openRouter";
import { hasNativeWebSearch } from "../convex/agent/webSearch";
import {
  assertOkToolResponse,
  UPSTREAM_AUTH_ERROR_MSG,
  UPSTREAM_PROVIDER_LIMIT_MSG,
  UPSTREAM_RATE_LIMIT_MSG,
  UPSTREAM_TEMP_ERROR_MSG,
} from "../convex/lib/aiTool";

const assertSafeMessage = (msg: string) => {
  expect(msg).not.toMatch(/out of credits/i);
  expect(msg).not.toContain("{");
  expect(msg).not.toContain("}");
  expect(msg).not.toContain("https://openrouter.ai");
  expect(msg).not.toContain("sk-or-v1-");
  expect(msg).not.toMatch(/<!doctype|<html/i);
};

test("default agent model is Gemini Helium with native web search", () => {
  expect(MODEL_ID).toBe("google/gemini-helium");
  expect(hasNativeWebSearch(MODEL_ID)).toBe(true);
});

test("formatUpstreamProviderError sanitizes 401/402/403/429/5xx and never triggers out-of-credits UI", () => {
  const cases: Array<[number, string, string]> = [
    [
      401,
      JSON.stringify({ error: { message: "No cookie auth credentials found", code: 401 } }),
      UPSTREAM_AUTH_ERROR_MSG,
    ],
    [
      402,
      JSON.stringify({
        error: {
          message:
            "This request requires more credits, or fewer max_tokens. You are out of credits.",
          code: 402,
        },
      }),
      UPSTREAM_PROVIDER_LIMIT_MSG,
    ],
    [
      403,
      JSON.stringify({
        error: {
          message:
            "Key limit exceeded (monthly limit). Manage it using https://openrouter.ai/settings/keys",
          code: 403,
        },
      }),
      UPSTREAM_PROVIDER_LIMIT_MSG,
    ],
    [
      403,
      JSON.stringify({
        error: { message: "Invalid API key sk-or-v1-secret", code: 401 },
      }),
      UPSTREAM_AUTH_ERROR_MSG,
    ],
    [
      403,
      JSON.stringify({ error: { message: "Unauthorized authentication failure" } }),
      UPSTREAM_AUTH_ERROR_MSG,
    ],
    [
      429,
      JSON.stringify({ error: { message: "Rate limit exceeded: free-models-per-min", code: 429 } }),
      UPSTREAM_RATE_LIMIT_MSG,
    ],
    [429, "", UPSTREAM_RATE_LIMIT_MSG],
    [500, JSON.stringify({ error: { message: "Internal failure sk-or-v1-abc" } }), UPSTREAM_TEMP_ERROR_MSG],
    [502, "<!DOCTYPE html><html><body>Bad Gateway</body></html>", UPSTREAM_TEMP_ERROR_MSG],
    [503, "", UPSTREAM_TEMP_ERROR_MSG],
    [504, "Gateway Timeout", UPSTREAM_TEMP_ERROR_MSG],
    [
      400,
      JSON.stringify({ error: { message: "Budget exceeded for workspace", type: "billing_error" } }),
      UPSTREAM_PROVIDER_LIMIT_MSG,
    ],
    [
      200,
      JSON.stringify({
        error: {
          message: "Provider returned error",
          metadata: { raw: JSON.stringify({ error: { message: "Insufficient credits" } }) },
        },
      }),
      UPSTREAM_PROVIDER_LIMIT_MSG,
    ],
    [200, "", "The AI service returned an empty response. Please try again."],
    [404, JSON.stringify({ error: { message: "No endpoints found for model" } }), "The requested AI model is currently unavailable. Please try again shortly."],
    [413, JSON.stringify({ error: { message: "Context length exceeded" } }), "The request exceeded the AI model's size limit. Please shorten your prompt or start a new chat."],
    [400, JSON.stringify({ error: { message: "Invalid parameter foo" } }), "The AI service could not process this request. Please try again."],
  ];

  for (const [status, rawBody, expected] of cases) {
    const out = formatUpstreamProviderError(status, rawBody);
    expect(out).toBe(expected);
    assertSafeMessage(out);
  }
});

test("assertOkToolResponse sanitizes upstream provider errors without leaking JSON or secrets", async () => {
  const apiKey = "sk-or-v1-supersecretkey";
  const ok = new Response(JSON.stringify({ ok: true }), { status: 200 });
  expect(await assertOkToolResponse(ok, "OpenRouter image generation", apiKey)).toBe(ok);

  await expect(
    assertOkToolResponse(new Response("", { status: 302 }), "Parallel Search", apiKey),
  ).rejects.toThrow("Parallel Search rejected redirect (302).");

  const sanitizedCases: Array<[number, string, string]> = [
    [
      402,
      JSON.stringify({ error: { message: `Out of credits for ${apiKey}`, code: 402 } }),
      UPSTREAM_PROVIDER_LIMIT_MSG,
    ],
    [
      403,
      JSON.stringify({
        error: {
          message: "Key limit exceeded. Visit https://openrouter.ai/settings/keys",
          code: 403,
        },
      }),
      UPSTREAM_PROVIDER_LIMIT_MSG,
    ],
    [
      429,
      JSON.stringify({ error: { message: "Too many requests", code: 429 } }),
      UPSTREAM_RATE_LIMIT_MSG,
    ],
    [502, "<!DOCTYPE html><html>Bad gateway</html>", UPSTREAM_TEMP_ERROR_MSG],
    [
      400,
      JSON.stringify({ error: { message: "Insufficient quota remaining" } }),
      UPSTREAM_PROVIDER_LIMIT_MSG,
    ],
  ];

  for (const [status, body, expected] of sanitizedCases) {
    let message = "";
    try {
      await assertOkToolResponse(new Response(body, { status }), "OpenRouter image generation", apiKey);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toBe(expected);
    expect(message).not.toContain(apiKey);
    assertSafeMessage(message);
  }

  let generic = "";
  try {
    await assertOkToolResponse(
      new Response(`bad query using ${apiKey}`, { status: 400 }),
      "Parallel Search",
      apiKey,
    );
  } catch (err) {
    generic = err instanceof Error ? err.message : String(err);
  }
  expect(generic).toBe("Parallel Search failed (400): bad query using [REDACTED]");

  // Secret straddling offset 300 must be redacted BEFORE truncation so no prefix leaks
  const prefix = "x".repeat(295);
  let straddling = "";
  try {
    await assertOkToolResponse(
      new Response(`${prefix}${apiKey} trailing`, { status: 400 }),
      "Parallel Search",
      apiKey,
    );
  } catch (err) {
    straddling = err instanceof Error ? err.message : String(err);
  }
  expect(straddling).not.toContain("sk-or");
  expect(straddling).not.toContain(apiKey);
  expect(straddling).toBe(`Parallel Search failed (400): ${prefix}[REDA`);
});
