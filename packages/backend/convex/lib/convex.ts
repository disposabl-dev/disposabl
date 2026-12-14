import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { env } from "../_generated/server";
import { base64url, ConfigurationError, decodeBase64, exchangeCode, get, post, readAccess } from "./oauth";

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
  return { client_id, client_secret, redirect_uri, key: decodeBase64(key) };
}

export function convexConnectionUrl(state: string) {
  const { client_id, redirect_uri } = config();
  const params = new URLSearchParams({ client_id, redirect_uri, response_type: "code", state });
  return `https://dashboard.convex.dev/oauth/authorize/team?${params}`;
}

const encoder = new TextEncoder();
const detailsUrl = `${api}/v1/token_details`;
type Details = { type: string; teamId: number };

async function tokenCipher(userId: Id<"users">, teamId: number, iv: Uint8Array<ArrayBuffer>) {
  const key = await crypto.subtle.importKey("raw", config().key, "AES-GCM", false, ["encrypt", "decrypt"]);
  const additionalData = encoder.encode(`${userId}:convex:${teamId}`);
  return { key, params: { name: "AES-GCM", iv, additionalData } };
}

async function seal(token: string, userId: Id<"users">, teamId: number) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const { key, params } = await tokenCipher(userId, teamId, iv);
  const data = await crypto.subtle.encrypt(params, key, encoder.encode(token));
  return base64url(new Uint8Array([...iv, ...new Uint8Array(data)]));
}

export async function checkConvex(
  userId: Id<"users">,
  { teamId, sealedAccessToken }: NonNullable<Doc<"connections">["convex"]>,
) {
  const bytes = decodeBase64(sealedAccessToken);
  const { key, params } = await tokenCipher(userId, teamId, bytes.subarray(0, 12));
  const decrypted = await crypto.subtle.decrypt(params, key, bytes.subarray(12));
  const token = new TextDecoder().decode(decrypted);
  const details = await readAccess<Details>(detailsUrl, token, [401, 403]);
  return details?.type === "teamToken" && details.teamId === teamId ? token : null;
}

export async function verifyTeam(code: string, userId: Id<"users">) {
  const { client_id, client_secret, redirect_uri } = config();
  const token = await exchangeCode(`${api}/oauth/token`, {
    client_id,
    client_secret,
    redirect_uri,
    grant_type: "authorization_code",
    code,
  });
  const teamSlug = /^team:([a-zA-Z0-9_-]+)\|[^|\s]+$/.exec(token)?.[1];
  if (!teamSlug) throw new ConvexError("Convex did not return a valid team token.");

  const { type, teamId } = await get<Details>(detailsUrl, token);
  if (type !== "teamToken" || !Number.isSafeInteger(teamId) || teamId < 1) {
    throw new ConvexError("Authorize access to a Convex team.");
  }
  return { teamId, teamSlug, sealedAccessToken: await seal(token, userId, teamId) };
}

export async function createConvexProject(token: string, teamId: number, slug: string): Promise<number> {
  const response = await post(`${api}/v1/teams/${teamId}/create_project`, token, {
    projectName: slug,
    deploymentType: "prod",
  });
  const id = response.ok && (await response.json()).id;
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new ConvexError(
      `Couldn’t create the Convex project for ${slug}. The GitHub repository is saved for retry.`,
    );
  }
  return id;
}
