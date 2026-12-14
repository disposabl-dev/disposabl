import { base64url } from "jose";
import { z } from "zod";
import type { Doc, Id } from "../_generated/dataModel";
import { env } from "../_generated/server";
import { credentials, ensure, positiveId } from "./oauth";

const api = "https://api.convex.dev";
const encoder = new TextEncoder();
const team = z.object({ type: z.literal("teamToken"), teamId: positiveId });
type Team = NonNullable<Doc<"connections">["convex"]>;

function encryptionKey() {
  const key = env.CONNECTIONS_ENCRYPTION_KEY;
  ensure(key && /^[a-zA-Z0-9+/]{43}=?$/.test(key), "Invalid connection encryption key.", 503);
  return base64url.decode(key).slice();
}

function oauth() {
  const {
    clientId: client_id,
    clientSecret: client_secret,
    redirectUrl: redirect_uri,
  } = credentials("convex");
  return { client_id, client_secret, redirect_uri };
}

export function convexConnectionUrl(state: string) {
  encryptionKey();
  const { client_id, redirect_uri } = oauth();
  const params = new URLSearchParams({ client_id, redirect_uri, response_type: "code", state });
  return `https://dashboard.convex.dev/oauth/authorize/team?${params}`;
}

async function request(path: string, options: RequestInit) {
  const response = await fetch(api + path, { ...options, redirect: "error" }).catch(() => null);
  ensure(
    response && response.status < 500 && response.status !== 429,
    "Convex unavailable. Retry later.",
    502,
  );
  return response;
}

async function teamIdFor(token: string) {
  const response = await request("/v1/token_details", { headers: { Authorization: `Bearer ${token}` } });
  if ([401, 403].includes(response.status)) return null;
  ensure(response.ok, "Couldn’t verify Convex access. Retry later.", 502);
  return team.safeParse(await response.json()).data?.teamId;
}

async function cipher(userId: Id<"users">, teamId: number, iv: Uint8Array<ArrayBuffer>) {
  const key = await crypto.subtle.importKey("raw", encryptionKey(), "AES-GCM", false, ["encrypt", "decrypt"]);
  const additionalData = encoder.encode(`${userId}:convex:${teamId}`);
  return { key, params: { name: "AES-GCM", iv, additionalData } };
}

export async function checkConvex(userId: Id<"users">, { teamId, sealedAccessToken }: Team) {
  const bytes = z.base64url().safeParse(sealedAccessToken).data;
  if (!bytes) return null;
  const data = base64url.decode(bytes);
  const { key, params } = await cipher(userId, teamId, data.slice(0, 12));
  const raw = await crypto.subtle.decrypt(params, key, data.slice(12)).catch(() => null);
  if (!raw) return null;
  const token = new TextDecoder().decode(raw);
  return (await teamIdFor(token)) === teamId ? token : null;
}

export async function verifyTeam(code: string, userId: Id<"users">) {
  const body = new URLSearchParams({ ...oauth(), grant_type: "authorization_code", code });
  const response = await request("/oauth/token", {
    method: "POST",
    body,
    headers: { Accept: "application/json" },
  });
  const token = response.ok && (await response.json())?.access_token;
  ensure(typeof token === "string", "Convex authorization failed.");
  const teamSlug = /^team:([a-zA-Z0-9_-]+)\|[^|\s]+$/.exec(token)?.[1];
  ensure(teamSlug, "Convex did not return a valid team token.");
  const teamId = await teamIdFor(token);
  ensure(teamId, "Authorize access to a Convex team.");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const { key, params } = await cipher(userId, teamId, iv);
  const data = await crypto.subtle.encrypt(params, key, encoder.encode(token));
  const sealedAccessToken = base64url.encode(new Uint8Array([...iv, ...new Uint8Array(data)]));
  return { teamId, teamSlug, sealedAccessToken };
}

export async function createConvexProject(token: string, teamId: number, projectName: string) {
  const response = await request(`/v1/teams/${teamId}/create_project`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ projectName, deploymentType: "prod" }),
  });
  const id = positiveId.safeParse(response.ok && (await response.json())?.id).data;
  ensure(id, "Couldn’t confirm Convex project creation.");
  return id;
}
