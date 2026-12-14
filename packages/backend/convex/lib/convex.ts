import { ConvexError } from "convex/values";
import { base64url } from "jose";
import type { Doc, Id } from "../_generated/dataModel";
import { env } from "../_generated/server";
import { ConfigurationError, exchangeCode, teamRequest, validId } from "./oauth";

export const convexCallbackPath = "/webhooks/connections/convex";
const api = "https://api.convex.dev";

function config() {
  const { CONVEX_OAUTH_CLIENT_ID: client_id, CONVEX_OAUTH_CLIENT_SECRET: client_secret } = env;
  const key = env.CONNECTIONS_ENCRYPTION_KEY;
  if (!client_id || !client_secret || !key)
    throw new ConfigurationError("Convex connections are not configured.");
  const redirect_uri = new URL(convexCallbackPath, env.CONVEX_SITE_URL).href;
  if (!/^[a-zA-Z0-9+/]{43}=?$/.test(key)) throw new ConfigurationError("Invalid connection encryption key.");
  return { oauth: { client_id, client_secret, redirect_uri }, key };
}

export function convexConnectionUrl(state: string) {
  const { client_id, redirect_uri } = config().oauth;
  const params = new URLSearchParams({ client_id, redirect_uri, response_type: "code", state });
  return `https://dashboard.convex.dev/oauth/authorize/team?${params}`;
}

const encoder = new TextEncoder();
type Team = NonNullable<Doc<"connections">["convex"]>;

async function teamIdFor(token: string) {
  const response = await teamRequest(`${api}/v1/token_details`, token);
  if ([401, 403].includes(response.status)) return null;
  if (!response.ok) throw new ConvexError("Couldn’t verify Convex access. Retry later.");
  const team = await response.json();
  return team?.type === "teamToken" && validId(team.teamId) ? team.teamId : null;
}

async function cipher(userId: Id<"users">, teamId: number, iv: Uint8Array<ArrayBuffer>) {
  const bytes = base64url.decode(config().key).slice();
  const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  const additionalData = encoder.encode(`${userId}:convex:${teamId}`);
  return { key, params: { name: "AES-GCM", iv, additionalData } };
}

export async function checkConvex(userId: Id<"users">, { teamId, sealedAccessToken }: Team) {
  const bytes = base64url.decode(sealedAccessToken);
  const { key, params } = await cipher(userId, teamId, bytes.slice(0, 12));
  const raw = await crypto.subtle.decrypt(params, key, bytes.slice(12));
  const token = new TextDecoder().decode(raw);
  return (await teamIdFor(token)) === teamId ? token : null;
}

export async function verifyTeam(code: string, userId: Id<"users">) {
  const grant = { ...config().oauth, grant_type: "authorization_code", code };
  const token = await exchangeCode(`${api}/oauth/token`, grant);
  const teamSlug = /^team:([a-zA-Z0-9_-]+)\|[^|\s]+$/.exec(token)?.[1];
  if (!teamSlug) throw new ConvexError("Convex did not return a valid team token.");
  const teamId = await teamIdFor(token);
  if (!teamId) throw new ConvexError("Authorize access to a Convex team.");

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const { key, params } = await cipher(userId, teamId, iv);
  const data = await crypto.subtle.encrypt(params, key, encoder.encode(token));
  const sealedAccessToken = base64url.encode(new Uint8Array([...iv, ...new Uint8Array(data)]));
  return { teamId, teamSlug, sealedAccessToken };
}

export async function createConvexProject(token: string, teamId: number, slug: string): Promise<number> {
  try {
    const response = await teamRequest(`${api}/v1/teams/${teamId}/create_project`, token, {
      projectName: slug,
      deploymentType: "prod",
    });
    const id = response.ok && (await response.json())?.id;
    if (validId(id)) return id;
  } catch {
    // The provider may have accepted the request before the connection failed.
  }
  throw new ConvexError(
    `GitHub created ${slug}. Check the repository and Convex team before retrying project creation.`,
  );
}
