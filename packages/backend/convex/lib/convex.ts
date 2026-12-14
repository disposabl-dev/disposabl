import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { env } from "../_generated/server";
import { ConfigurationError, exchangeCode, get } from "./oauth";

export const convexCallbackPath = "/webhooks/connections/convex";
const api = "https://api.convex.dev";

function config() {
  const {
    CONVEX_OAUTH_CLIENT_ID: client_id,
    CONVEX_OAUTH_CLIENT_SECRET: client_secret,
    CONNECTIONS_ENCRYPTION_KEY: key,
  } = env;
  if (!client_id || !client_secret || !key)
    throw new ConfigurationError("Convex connections are not configured.");
  const redirect_uri = new URL(convexCallbackPath, env.CONVEX_SITE_URL).href;
  if (!/^[a-zA-Z0-9+/]{43}=?$/.test(key)) throw new ConfigurationError("Invalid connection encryption key.");
  const bytes = Uint8Array.from(atob(key), (c) => c.charCodeAt(0));
  return { client_id, client_secret, redirect_uri, key: bytes };
}

export function convexConnectionUrl(state: string) {
  const { client_id, redirect_uri } = config();
  const params = new URLSearchParams({ client_id, redirect_uri, response_type: "code", state });
  return `https://dashboard.convex.dev/oauth/authorize/team?${params}`;
}

async function seal(token: string, bytes: Uint8Array<ArrayBuffer>, userId: Id<"users">, teamId: number) {
  const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoder = new TextEncoder();
  const additionalData = encoder.encode(`${userId}:convex:${teamId}`);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData },
    key,
    encoder.encode(token),
  );
  return btoa(String.fromCharCode(...iv, ...new Uint8Array(ciphertext)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export async function verifyTeam(code: string, userId: Id<"users">) {
  const { client_id, client_secret, redirect_uri, key } = config();
  const token = await exchangeCode(`${api}/oauth/token`, {
    client_id,
    client_secret,
    redirect_uri,
    grant_type: "authorization_code",
    code,
  });
  const teamSlug = /^team:([a-zA-Z0-9_-]+)\|[^|\s]+$/.exec(token)?.[1];
  if (!teamSlug) throw new ConvexError("Convex did not return a valid team token.");

  const { type, teamId } = await get<{ type: string; teamId: number }>(`${api}/v1/token_details`, token);
  if (type !== "teamToken" || !Number.isSafeInteger(teamId) || teamId < 1) {
    throw new ConvexError("Authorize access to a Convex team.");
  }
  return { teamId, teamSlug, sealedAccessToken: await seal(token, key, userId, teamId) };
}
