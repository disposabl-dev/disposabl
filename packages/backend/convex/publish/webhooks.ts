import { verifyAppleWebhookSignature } from "@disposabl/store-clients/crypto";
import { mapAppleStateToChangeLifecycle } from "@disposabl/store-clients/policies";
import { internal } from "../_generated/api";
import { env, httpAction } from "../_generated/server";
import { SCOPES, unsealOrThrow } from "../lib/crypto";
import {
  extractNotificationToken,
  extractTextBody,
  fetchResendReceivedEmail,
  parseStoreNotificationEmail,
  verifyResendWebhookSignature,
} from "./mail";

function mapAppleWebhookState(
  rawState: string | undefined,
): "submitted" | "reviewing" | "approved" | "live" | "rejected" | undefined {
  if (!rawState) return undefined;
  const lc = mapAppleStateToChangeLifecycle(rawState);
  if (lc === "live") return "live";
  if (lc === "approved") return "approved";
  if (lc === "reviewing") return "reviewing";
  if (lc === "rejected") return "rejected";
  if (lc === "waiting_for_review") return "submitted";
  return undefined;
}

/**
 * POST /webhooks/apple
 * Receives App Store Connect 4.6.1 webhook events (version state transitions, build uploads, beta feedback),
 * verifies per-app HMAC-SHA256 signature from `appConnections.appleStore.webhookSecret`, and updates state.
 */
export const appleWebhook = httpAction(async (ctx, request) => {
  const rawBody = await request.text();
  if (!rawBody) return new Response("Empty body", { status: 400 });

  let payload: {
    data?: {
      type?: string;
      id?: string;
      attributes?: {
        newValue?: string;
        oldValue?: string;
        appId?: string;
      };
      relationships?: {
        app?: { data?: { id?: string } };
        instance?: { data?: { id?: string; type?: string } };
      };
    };
  };
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }

  // Handle Apple ping verification events gracefully
  const eventType = payload.data?.type ?? "";
  if (eventType === "webhookPingCreated") {
    return new Response(JSON.stringify({ ok: true, ping: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  const externalAppId =
    payload.data?.relationships?.app?.data?.id ?? payload.data?.attributes?.appId;
  if (!externalAppId) {
    return new Response(JSON.stringify({ ok: true, ignored: "missing app id" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  const matched = await ctx.runQuery(internal.publish.internal.findByAppleExternalIdInternal, {
    externalId: externalAppId,
  });
  if (!matched || !matched.appConn.appleStore?.webhookSecret) {
    return new Response(JSON.stringify({ ok: true, ignored: "unknown app" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  const secret = await unsealOrThrow(
    matched.app.userId,
    SCOPES.appAppleWebhook(matched.app._id),
    matched.appConn.appleStore.webhookSecret,
    "Apple webhook secret",
  );
  const sig = request.headers.get("X-Apple-SIGNATURE");
  const valid = await verifyAppleWebhookSignature(rawBody, secret, sig);
  if (!valid) {
    return new Response("Invalid signature", { status: 401 });
  }

  const instanceId = payload.data?.relationships?.instance?.data?.id;
  const newValue = payload.data?.attributes?.newValue;
  const mappedStatus = mapAppleWebhookState(newValue);

  await ctx.runMutation(internal.publish.internal.recordSubmissionUpdateInternal, {
    appId: matched.app._id,
    store: "apple",
    ...(instanceId ? { targetKey: `apple:version:${instanceId}` } : {}),
    subjectType: eventType.toLowerCase().includes("beta") ? "beta_build" : "app_version",
    label: instanceId ? `App Store version ${instanceId}` : "App Store release",
    ...(mappedStatus ? { status: mappedStatus } : {}),
    ...(newValue ? { rawStoreState: newValue } : {}),
    title: newValue
      ? `Apple webhook: ${newValue}`
      : `Apple webhook event (${eventType || "update"})`,
    body: rawBody.slice(0, 4_000),
    source: "apple_webhook",
  });

  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
});

/**
 * POST /webhooks/publish-mail
 * Receives Resend inbound email webhooks (`publish+<token>@<RESEND_INBOUND_DOMAIN>`)
 * to capture Google Play review status & rejection comments and Apple Resolution Center messages.
 */
export const publishMailWebhook = httpAction(async (ctx, request) => {
  const rawBody = await request.text();
  if (!rawBody) return new Response("Empty body", { status: 400 });

  const secret = env.RESEND_WEBHOOK_SECRET?.trim();
  if (!secret) {
    return new Response("Resend webhook secret not configured", { status: 503 });
  }
  const verified = await verifyResendWebhookSignature({
    payload: rawBody,
    secret,
    svixId: request.headers.get("svix-id"),
    svixTimestamp: request.headers.get("svix-timestamp"),
    svixSignature: request.headers.get("svix-signature"),
  });
  if (!verified) return new Response("Invalid webhook signature", { status: 401 });

  let body: {
    type?: string;
    data?: {
      email_id?: string;
      from?: string;
      to?: string[] | string;
      subject?: string;
      text?: string | null;
      html?: string | null;
    };
  };
  try {
    body = JSON.parse(rawBody);
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }

  if (body.type && body.type !== "email.received") {
    return new Response(JSON.stringify({ ok: true, ignored: body.type }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  const data = body.data ?? {};
  let from = data.from ?? "";
  let toList = Array.isArray(data.to) ? data.to : data.to ? [data.to] : [];
  let subject = data.subject ?? "";
  let text = data.text ?? null;
  let html = data.html ?? null;

  // Resend `email.received` webhooks omit body; fetch full received email if RESEND_API_KEY is present
  if (!text && !html && data.email_id && env.RESEND_API_KEY?.trim()) {
    const full = await fetchResendReceivedEmail(env.RESEND_API_KEY.trim(), data.email_id);
    if (full) {
      from = full.from ?? from;
      if (full.to?.length) toList = full.to;
      subject = full.subject ?? subject;
      text = full.text ?? text;
      html = full.html ?? html;
    }
  }

  const token = extractNotificationToken(toList);
  if (!token) {
    return new Response(JSON.stringify({ ok: true, ignored: "no publish token" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  const matched = await ctx.runQuery(internal.publish.internal.findByEmailTokenInternal, { token });
  if (!matched) {
    return new Response(JSON.stringify({ ok: true, ignored: "unknown token" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  const parsed = parseStoreNotificationEmail({
    from,
    subject,
    bodyText: extractTextBody(text, html),
  });
  const store = parsed.store ?? matched.store;

  await ctx.runMutation(internal.publish.internal.recordSubmissionUpdateInternal, {
    appId: matched.app._id,
    store,
    ...(parsed.matchedStatus ? { status: parsed.matchedStatus } : {}),
    ...(parsed.matchedStatus === "rejected" && parsed.comment ? { reason: parsed.comment } : {}),
    title: parsed.title,
    ...(parsed.comment ? { body: parsed.comment } : {}),
    source: "resend_email",
    ...(parsed.isManagedPublishingReady ? { managedPublishingDetected: true } : {}),
  });

  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
});
