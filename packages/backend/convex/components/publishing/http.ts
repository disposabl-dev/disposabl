import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { env, httpAction } from "./_generated/server";
import { verifyAppleWebhookSignature, verifyResendSvixSignature } from "./crypto";

const http = httpRouter();

http.route({
  path: "/health",
  method: "GET",
  handler: httpAction(async () => {
    return new Response(
      JSON.stringify({
        ok: true,
        component: "publishing",
        resendWebhookConfigured: Boolean(env.RESEND_WEBHOOK_SECRET?.trim()),
        resendApiConfigured: Boolean(env.RESEND_API_KEY?.trim()),
        inboundDomain: env.RESEND_INBOUND_DOMAIN?.trim() || null,
      }),
      { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } },
    );
  }),
});

http.route({
  path: "/webhooks/apple",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const rawBody = await request.text();
    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }

    const url = new URL(request.url);
    const appIdParam = url.searchParams.get("appId")?.trim() || undefined;
    const data = payload?.data;
    const eventType = typeof data?.type === "string" ? data.type : "";
    const eventId = typeof data?.id === "string" ? data.id : "";
    const instanceType = data?.relationships?.instance?.data?.type;
    const instanceId =
      typeof data?.relationships?.instance?.data?.id === "string"
        ? data.relationships.instance.data.id
        : undefined;
    const storeVersionId = instanceType === "appStoreVersions" ? instanceId : undefined;

    const cfg = await ctx.runQuery(internal.lib.resolveAppleWebhookConfig, {
      appId: appIdParam,
      storeVersionId,
    });
    if (!cfg) {
      return new Response("App webhook not configured", { status: 404 });
    }

    const sig = request.headers.get("x-apple-signature");
    const valid = await verifyAppleWebhookSignature(rawBody, sig, cfg.appleWebhookSecret);
    if (!valid) {
      return new Response("Invalid signature", { status: 401 });
    }

    if (eventType && eventId) {
      await ctx.runMutation(internal.lib.handleAppleWebhookEvent, {
        appId: cfg.appId,
        userId: cfg.userId,
        identifier: cfg.identifier,
        externalAppId: cfg.externalAppId,
        eventId,
        eventType,
        storeVersionId,
        newValue:
          typeof data?.attributes?.newValue === "string" ? data.attributes.newValue : undefined,
        oldValue:
          typeof data?.attributes?.oldValue === "string" ? data.attributes.oldValue : undefined,
      });
    }

    return new Response(null, { status: 204 });
  }),
});

http.route({
  path: "/webhooks/resend",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const secret = env.RESEND_WEBHOOK_SECRET?.trim();
    if (!secret) {
      return new Response("RESEND_WEBHOOK_SECRET not configured", { status: 503 });
    }

    const rawBody = await request.text();
    const valid = await verifyResendSvixSignature(
      rawBody,
      {
        id: request.headers.get("svix-id"),
        timestamp: request.headers.get("svix-timestamp"),
        signature: request.headers.get("svix-signature"),
      },
      secret,
    );
    if (!valid) {
      return new Response("Invalid signature", { status: 401 });
    }

    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }

    if (payload?.type !== "email.received" || !payload?.data) {
      return new Response(null, { status: 204 });
    }

    const data = payload.data;
    const emailId = typeof data.email_id === "string" ? data.email_id : "";
    if (!emailId) return new Response(null, { status: 204 });

    const to = Array.isArray(data.to)
      ? data.to.filter((x: unknown): x is string => typeof x === "string")
      : Array.isArray(data.received_for)
        ? data.received_for.filter((x: unknown): x is string => typeof x === "string")
        : [];
    const from = typeof data.from === "string" ? data.from : "";
    const subject = typeof data.subject === "string" ? data.subject : "";
    const fallbackText =
      typeof data.text === "string"
        ? data.text
        : typeof data.textBody === "string"
          ? data.textBody
          : undefined;

    await ctx.runAction(internal.lib.processInboundEmail, {
      emailId,
      from,
      to,
      subject,
      fallbackText,
    });

    return new Response(null, { status: 204 });
  }),
});

export default http;
