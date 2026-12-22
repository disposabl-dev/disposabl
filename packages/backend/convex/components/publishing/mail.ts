import type { ReleaseStatus, StoreKind } from "./state";

export const MAX_EMAIL_BODY_CHARS = 20_000;
export const MAX_EMAIL_COMMENT_CHARS = 4_000;

export type ParsedStoreEmail = {
  store?: StoreKind;
  matchedStatus?: ReleaseStatus;
  title: string;
  comment?: string;
  versionHint?: string;
  packageHint?: string;
  isManagedPublishingReady?: boolean;
  isVerificationOrTest?: boolean;
};

export function extractNotificationToken(recipients: string[]): string | null {
  for (const raw of recipients) {
    const email = raw.match(/<([^>]+)>/)?.[1] ?? raw.trim();
    const local = email.split("@", 1)[0]?.toLowerCase() ?? "";
    const match = /^publish\+([a-z0-9_-]{8,64})$/.exec(local);
    if (match?.[1]) return match[1];
  }
  return null;
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractTextBody(text?: string | null, html?: string | null): string {
  if (text && text.trim()) {
    return text
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  if (html && html.trim()) return stripHtml(html);
  return "";
}

export function parseStoreNotificationEmail(input: {
  from: string;
  subject: string;
  bodyText: string;
}): ParsedStoreEmail {
  const fromLower = input.from.toLowerCase();
  const subject = input.subject.trim();
  const body = input.bodyText.trim();
  const combined = `${subject}\n${body}`.toLowerCase();

  const isPlaySender =
    fromLower.includes("googleplay") ||
    fromLower.includes("play-console") ||
    fromLower.includes("@google.com") ||
    combined.includes("google play");
  const isAppleSender =
    fromLower.includes("email.apple.com") ||
    fromLower.includes("@apple.com") ||
    combined.includes("app store connect") ||
    combined.includes("resolution center");

  const store: StoreKind | undefined = isPlaySender
    ? "play"
    : isAppleSender
      ? "apple"
      : undefined;

  const packageHint = body.match(/\b([a-z][a-z0-9_]*\.[a-z0-9_]+(?:\.[a-z0-9_]+)+)\b/)?.[1];
  const versionHint =
    `${subject} ${body}`.match(/\b(?:version|v)\s*([0-9]+\.[0-9]+(?:\.[0-9]+)?)\b/i)?.[1] ??
    `${subject} ${body}`.match(/\bversion\s*code\s*[:#]?\s*(\d{2,10})\b/i)?.[1];

  const snippet = body ? body.slice(0, MAX_EMAIL_COMMENT_CHARS) : subject;

  // Test or verification emails (e.g. Play Console email recipient confirmation / verification / test alert).
  if (
    combined.includes("verify your email") ||
    combined.includes("confirmation code") ||
    combined.includes("test notification") ||
    combined.includes("forwarding confirmation") ||
    combined.includes("added as an email recipient") ||
    combined.includes("added you as an email recipient") ||
    combined.includes("receive emails about")
  ) {
    return {
      store,
      title: subject || "Store notification email connected",
      comment: snippet,
      packageHint,
      isVerificationOrTest: true,
    };
  }

  // Google Play status rules
  if (store === "play" || !store) {
    if (
      combined.includes("update is live") ||
      combined.includes("now live on google play") ||
      combined.includes("is now available on google play") ||
      combined.includes("changes are now live")
    ) {
      return {
        store: "play",
        matchedStatus: "live",
        title: "Google Play confirmed update is live",
        comment: snippet,
        versionHint,
        packageHint,
      };
    }

    if (
      combined.includes("ready to publish") ||
      combined.includes("changes ready to publish") ||
      combined.includes("approved and ready to publish")
    ) {
      return {
        store: "play",
        matchedStatus: "approved",
        title: "Google Play approved — Managed Publishing waiting",
        comment: snippet,
        versionHint,
        packageHint,
        isManagedPublishingReady: true,
      };
    }

    if (
      combined.includes("update rejected") ||
      combined.includes("app rejected") ||
      combined.includes("was not accepted") ||
      combined.includes("policy violation") ||
      combined.includes("issue found") ||
      combined.includes("removed from google play")
    ) {
      return {
        store: "play",
        matchedStatus: "rejected",
        title: "Google Play rejected the update",
        comment: snippet,
        versionHint,
        packageHint,
      };
    }

    if (
      combined.includes("action required") ||
      combined.includes("additional review") ||
      combined.includes("taking longer than usual") ||
      combined.includes("more information") ||
      combined.includes("needs attention")
    ) {
      return {
        store: "play",
        matchedStatus: "additional_review",
        title: "Google Play requested additional review",
        comment: snippet,
        versionHint,
        packageHint,
      };
    }
  }

  // Apple App Store Connect email rules (secondary to native Apple webhooks; detects Resolution Center messages!)
  if (store === "apple") {
    if (
      combined.includes("resolution center") ||
      combined.includes("there is a message") ||
      combined.includes("additional information")
    ) {
      return {
        store: "apple",
        matchedStatus: "additional_review",
        title: "Apple sent a Resolution Center message",
        comment: snippet,
        versionHint,
      };
    }
    if (combined.includes("rejected")) {
      return {
        store: "apple",
        matchedStatus: "rejected",
        title: "Apple App Store review rejected",
        comment: snippet,
        versionHint,
      };
    }
    if (combined.includes("ready for distribution") || combined.includes("ready for sale")) {
      return {
        store: "apple",
        matchedStatus: "live",
        title: "Apple confirmed app is live",
        comment: snippet,
        versionHint,
      };
    }
  }

  return {
    store,
    title: subject || "Store notification received",
    comment: snippet,
    versionHint,
    packageHint,
  };
}

export async function fetchResendReceivedEmail(
  apiKey: string,
  emailId: string,
): Promise<{
  from?: string;
  to?: string[];
  subject?: string;
  text?: string | null;
  html?: string | null;
} | null> {
  const res = await fetch(
    `https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      redirect: "error",
    },
  );
  if (!res.ok) return null;
  return (await res.json().catch(() => null)) as {
    from?: string;
    to?: string[];
    subject?: string;
    text?: string | null;
    html?: string | null;
  } | null;
}
