import { ConvexHttpClient } from "convex/browser";
import { api } from "../convex/_generated/api.js";

const { ACTIONS_ID_TOKEN_REQUEST_URL, ACTIONS_ID_TOKEN_REQUEST_TOKEN, DISPOSABL_CLOUD_URL, PLATFORM } =
  process.env;

if (!ACTIONS_ID_TOKEN_REQUEST_URL || !ACTIONS_ID_TOKEN_REQUEST_TOKEN || !DISPOSABL_CLOUD_URL) {
  throw new Error("GitHub OIDC and the Disposabl backend URL are required.");
}
const request = new URL(ACTIONS_ID_TOKEN_REQUEST_URL);
request.searchParams.set("audience", DISPOSABL_CLOUD_URL);
const identity = await fetch(request, {
  headers: { Authorization: `Bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
  redirect: "error",
});
if (!identity.ok) throw new Error(`GitHub OIDC failed (${identity.status}).`);
const { value } = await identity.json();
if (!value) throw new Error("GitHub did not issue an identity token.");

const client = new ConvexHttpClient(DISPOSABL_CLOUD_URL);
client.setAuth(value);
const artifact = (extension) => Bun.file(`../../apps/app/artifacts/app.${extension}`);
const uploads = await client.mutation(api.deployments.index.generateUploadUrls, {
  platform: PLATFORM,
  includeBundle: PLATFORM === "android" && (await artifact("aab").exists()),
});

for (const { extension, contentType, disposition, url } of uploads) {
  const body = artifact(extension);
  if (!body.size) throw new Error(`Missing or empty ${extension} build.`);
  const response = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": contentType, "Content-Disposition": disposition },
    body,
    redirect: "error",
  }).catch(() => null); // A network error can contain the signed URL.
  if (!response?.ok)
    throw new Error(
      `Backblaze upload failed for ${extension} (${response?.status ?? "network error"}).`,
    );
  console.log(`Uploaded ${extension} to Backblaze.`);
}
