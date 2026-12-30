import { verifyAppleWebhookSignature } from "@disposabl/store-clients/crypto";
import { mapAppleStateToChangeLifecycle } from "@disposabl/store-clients/policies";
import { internal } from "../_generated/api";
import { env, httpAction } from "../_generated/server";
import { SCOPES, unsealOrThrow } from "../lib/crypto";
import {
  extractNotificationToken,
  extractTextBody,
  fetchResendReceivedEmail,
  hasAuthenticatedStoreSender,
  parseStoreNotificationEmail,
  verifyResendWebhookSignature,
  type EmailHeaderMap,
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

  // Route via per-app `?token=` query parameter first (Apple event payloads omit `relationships.app`),
  // with fallback to `relationships.app` / `attributes.appId` for backwards compatibility.
  const urlToken = new URL(request.url).searchParams.get("token")?.trim() || undefined;
  const externalAppId =
    payload.data?.relationships?.app?.data?.id ?? payload.data?.attributes?.appId;

  const matched = urlToken
    ? await ctx.runQuery(internal.publish.internal.findByAppleWebhookTokenInternal, {
        token: urlToken,
      })
    : externalAppId
      ? await ctx.runQuery(internal.publish.internal.findByAppleExternalIdInternal, {
          externalId: externalAppId,
        })
      : null;

  if (!matched || !matched.appConn.appleStore?.webhookSecret) {
    return new Response(JSON.stringify({ ok: true, ignored: "unknown webhook target" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  // Always verify Apple HMAC-SHA256 signature BEFORE acting on any event (including webhookPingCreated).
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

  const eventType = payload.data?.type ?? "";
  if (eventType === "webhookPingCreated") {
    return new Response(JSON.stringify({ ok: true, ping: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  const instanceId = payload.data?.relationships?.instance?.data?.id;
  const instanceType = payload.data?.relationships?.instance?.data?.type ?? "";
  const newValue = payload.data?.attributes?.newValue;
  const mappedStatus = mapAppleWebhookState(newValue);
  const isBetaEvent =
    eventType.toLowerCase().includes("beta") || instanceType.toLowerCase().includes("beta");
  const deferLivePoll = !isBetaEvent && mappedStatus === "live" && Boolean(instanceId);
  const externalEventId = payload.data?.id ? `apple:${payload.data.id}` : undefined;

  await ctx.runMutation(internal.publish.internal.recordSubmissionUpdateInternal, {
    appId: matched.app._id,
    store: "apple",
    ...(instanceId
      ? {
          targetKey: isBetaEvent
            ? `apple:beta:${instanceId}`
            : `apple:version:${instanceId}`,
        }
      : {}),
    subjectType: isBetaEvent ? "beta_build" : "app_version",
    label: instanceId
      ? isBetaEvent
        ? `TestFlight build ${instanceId}`
        : `App Store version ${instanceId}`
      : "App Store release",
    ...(!deferLivePoll && mappedStatus ? { status: mappedStatus } : {}),
    ...(deferLivePoll ? { deferLivePoll: true } : {}),
    ...(newValue ? { rawStoreState: newValue } : {}),
    ...(externalEventId ? { externalEventId } : {}),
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
      headers?: EmailHeaderMap;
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
  let headers: EmailHeaderMap | undefined = data.headers;

  // Resend `email.received` webhooks omit body and Authentication-Results headers;
  // fetch the full received email whenever either is absent, returning 503 on transient failure so Svix retries.
  if ((!headers || (!text && !html)) && data.email_id && env.RESEND_API_KEY?.trim()) {
    const full = await fetchResendReceivedEmail(env.RESEND_API_KEY.trim(), data.email_id);
    if (!full) {
      return new Response("Failed to fetch received email body; retry requested", {
        status: 503,
      });
    }
    from = full.from ?? from;
    if (full.to?.length) toList = full.to;
    subject = full.subject ?? subject;
    text = full.text ?? text;
    html = full.html ?? html;
    headers = full.headers ?? headers;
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
    expectedStore: matched.store,
  });
  // Always route strictly to the store owning the unique per-app emailToken.
  const store = matched.store;
  // Require BOTH RFC 5322 Apple/Google sender domain AND cryptographic DMARC/DKIM pass in Authentication-Results
  // before mutating tracked submission state. Unauthenticated mail is stored strictly as a read-only note.
  const trustedSender = hasAuthenticatedStoreSender(store, from, headers);
  const svixId = request.headers.get("svix-id")?.trim();
  const externalEventId = data.email_id
    ? `resend:${data.email_id}`
    : svixId
      ? `svix:${svixId}`
      : undefined;

  await ctx.runMutation(internal.publish.internal.recordSubmissionUpdateInternal, {
    appId: matched.app._id,
    store,
    ...(trustedSender && parsed.matchedStatus ? { status: parsed.matchedStatus } : {}),
    ...(trustedSender && parsed.matchedStatus === "rejected" && parsed.comment
      ? { reason: parsed.comment }
      : {}),
    ...(parsed.versionHint ? { versionHint: parsed.versionHint } : {}),
    ...(parsed.packageHint ? { packageHint: parsed.packageHint } : {}),
    ...(externalEventId ? { externalEventId } : {}),
    title: trustedSender ? parsed.title : `[Unverified sender] ${subject || parsed.title}`,
    ...(parsed.comment
      ? {
          body: trustedSender
            ? parsed.comment
            : `From: ${from || "unknown"}\n\n${parsed.comment}`,
        }
      : {}),
    source: "resend_email",
    ...(trustedSender && parsed.isManagedPublishingReady
      ? { managedPublishingDetected: true }
      : {}),
  });

  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
});
