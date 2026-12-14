import { base64url } from "jose";
import { z } from "zod/mini";
import type { Doc, Id } from "../_generated/dataModel";
import { env } from "../_generated/server";
import { ensure } from "./errors";
import { credentials, positiveId } from "./oauth";

const api = "https://api.convex.dev";
const encoder = new TextEncoder();
const team = z.object({ type: z.literal("teamToken"), teamId: positiveId });
type Team = NonNullable<Doc<"connections">["convex"]>;

function keyBytes() {
  const key = env.CONNECTIONS_ENCRYPTION_KEY;
  ensure(key && /^[a-zA-Z0-9+/]{43}=?$/.test(key), "Convex connections are not configured.", 503);
  return base64url.decode(key).slice();
}

export function convexConnectionUrl(state: string) {
  keyBytes();
  const { client_id, redirect_uri } = credentials("convex");
  const params = new URLSearchParams({ client_id, redirect_uri, response_type: "code", state });
  return `https://dashboard.convex.dev/oauth/authorize/team?${params}`;
}

async function convexJson(path: string, options: RequestInit) {
  const response = await fetch(api + path, { ...options, redirect: "error" }).catch(() => null);
  const unavailable = "Convex unavailable. Retry later.";
  const denied = path === "/oauth/token" ? [400, 401, 403] : [401, 403];
  if (denied.includes(response?.status ?? 0)) return null;
  ensure(response?.ok, unavailable, 502);
  const data = await response.json().catch(() => null);
  ensure(data, unavailable, 502);
  return data;
}

async function teamIdFor(token: string) {
  const data = await convexJson("/v1/token_details", { headers: { Authorization: `Bearer ${token}` } });
  return team.safeParse(data).data?.teamId;
}

async function encryptionKey() {
  return crypto.subtle.importKey("raw", keyBytes(), "AES-GCM", false, ["encrypt", "decrypt"]);
}

function cipher(userId: Id<"users">, teamId: number, iv: Uint8Array<ArrayBuffer>) {
  return { name: "AES-GCM", iv, additionalData: encoder.encode(`${userId}:convex:${teamId}`) };
}

export async function checkConvex(userId: Id<"users">, { teamId, sealedAccessToken }: Team) {
  if (!z.base64url().safeParse(sealedAccessToken).success) return null;
  const data = base64url.decode(sealedAccessToken);
  const key = await encryptionKey();
  const params = cipher(userId, teamId, data.slice(0, 12));
  const raw = await crypto.subtle.decrypt(params, key, data.slice(12)).catch(() => null);
  if (!raw) return null;
  const token = new TextDecoder().decode(raw);
  if ((await teamIdFor(token)) !== teamId) return null;
  return (slug: string) => createConvexProject(token, teamId, slug);
}

export async function verifyTeam(code: string, userId: Id<"users">) {
  const key = await encryptionKey();
  const body = new URLSearchParams({ ...credentials("convex"), grant_type: "authorization_code", code });
  const headers = { Accept: "application/json" };
  const response = await convexJson("/oauth/token", { method: "POST", body, headers });
  const token = response?.access_token;
  ensure(typeof token === "string", "Convex authorization failed.");
  const teamSlug = /^team:([a-zA-Z0-9_-]+)\|[^|\s]+$/.exec(token)?.[1];
  ensure(teamSlug, "Convex did not return a valid team token.");
  const teamId = await teamIdFor(token);
  ensure(teamId, "Authorize access to a Convex team.");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const params = cipher(userId, teamId, iv);
  const data = await crypto.subtle.encrypt(params, key, encoder.encode(token));
  const sealedAccessToken = base64url.encode(new Uint8Array([...iv, ...new Uint8Array(data)]));
  return { teamId, teamSlug, sealedAccessToken };
}

async function createConvexProject(token: string, teamId: number, projectName: string) {
  const response = await convexJson(`/v1/teams/${teamId}/create_project`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ projectName, deploymentType: "prod" }),
  });
  return positiveId.parse(response?.id);
}
