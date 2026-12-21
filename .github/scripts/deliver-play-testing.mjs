#!/usr/bin/env bun
/**
 * Uploads a release-signed Android App Bundle (.aab) to Google Play's
 * `internal` testing track via the Android Publisher v3 REST API
 * (never promotes to production).
 *
 * Required secret:
 *   - GOOGLE_PLAY_SERVICE_ACCOUNT (JSON key for a Google Play service account
 *     with Release Manager / Testing track permissions on `com.yastai.disposabl`)
 */
import { sign } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const PLAY_SCOPE = "https://www.googleapis.com/auth/androidpublisher";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const API_BASE = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";

function summary(line) {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  }
}

async function mintAccessToken(serviceAccountJson) {
  const { client_email, private_key } = JSON.parse(serviceAccountJson);
  if (!client_email || !private_key) {
    throw new Error("GOOGLE_PLAY_SERVICE_ACCOUNT is missing client_email or private_key.");
  }
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const input = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({
    iss: client_email,
    scope: PLAY_SCOPE,
    aud: TOKEN_ENDPOINT,
    iat: now,
    exp: now + 300,
  })}`;
  const pem = private_key.includes("\\n") ? private_key.replaceAll("\\n", "\n") : private_key;
  const assertion = `${input}.${sign("sha256", Buffer.from(input), pem).toString("base64url")}`;
  const res = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    redirect: "error",
  });
  if (!res.ok) {
    throw new Error(`Google OAuth token request failed (HTTP ${res.status}).`);
  }
  const data = await res.json();
  if (typeof data.access_token !== "string" || !data.access_token) {
    throw new Error("Google OAuth did not return an access_token.");
  }
  return data.access_token;
}

function createPlayClient(packageName, accessToken) {
  const pkg = encodeURIComponent(packageName);
  return async (method, subPath, { body, contentType = "application/json", upload = false } = {}) => {
    const base = upload
      ? `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${pkg}`
      : `${API_BASE}/${pkg}`;
    const res = await fetch(`${base}${subPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body !== undefined ? { "Content-Type": contentType } : {}),
      },
      body:
        body === undefined
          ? undefined
          : contentType === "application/json"
            ? JSON.stringify(body)
            : body,
      redirect: "error",
    });
    if (!res.ok) {
      const payload = await res.json().catch(() => null);
      const apiMessage = payload?.error?.message ?? "";
      const err = new Error(`Google Play ${method} ${subPath}: HTTP ${res.status} ${apiMessage}`.trim());
      err.status = res.status;
      err.apiMessage = apiMessage;
      throw err;
    }
    return res.status === 204 ? null : res.json().catch(() => null);
  };
}

async function main() {
  const aabArg = process.argv[2];
  if (!aabArg) throw new Error("Usage: deliver-play-testing.mjs <path-to-aab>");
  const aabPath = resolve(aabArg);
  if (!existsSync(aabPath)) {
    throw new Error(`Missing signed AAB at ${aabPath}`);
  }

  const credentials = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT?.trim();
  if (!credentials) {
    console.log("::notice::Skipping automatic Google Play internal testing upload (GOOGLE_PLAY_SERVICE_ACCOUNT not set).");
    summary("- **Google Play Testing**: Skipped — configure GitHub secret `GOOGLE_PLAY_SERVICE_ACCOUNT` to auto-deliver merges on `main` to Google Play Internal Testing.");
    return;
  }

  const project = JSON.parse(readFileSync(resolve("disposabl.json"), "utf8"));
  const packageName = project.androidId || project.id;
  const version = process.env.APP_VERSION || project.version || "1.2.0";
  const versionCode = Number(process.env.APP_BUILD_NUMBER || 30000 + Number(process.env.GITHUB_RUN_NUMBER || 1));
  const track = process.env.PLAY_TRACK || "internal";
  if (track === "production") {
    throw new Error("Refusing to auto-publish to Google Play production track. Use internal or alpha.");
  }

  const accessToken = await mintAccessToken(credentials);
  const api = createPlayClient(packageName, accessToken);
  const edit = await api("POST", "/edits", { body: {} });
  if (typeof edit?.id !== "string" || !edit.id) {
    throw new Error("Google Play did not return an edit ID.");
  }
  const editPath = `/edits/${encodeURIComponent(edit.id)}`;
  let committed = false;

  try {
    try {
      const uploaded = await api("POST", `${editPath}/bundles?uploadType=media`, {
        body: readFileSync(aabPath),
        contentType: "application/octet-stream",
        upload: true,
      });
      if (Number(uploaded?.versionCode) !== versionCode) {
        throw new Error(
          `Uploaded bundle versionCode ${uploaded?.versionCode} did not match expected ${versionCode}.`,
        );
      }
    } catch (error) {
      if (
        (error?.status === 400 || error?.status === 403 || error?.status === 409) &&
        /already (?:been )?used|already exists/i.test(error?.apiMessage || error?.message || "")
      ) {
        const existing = ((await api("GET", `${editPath}/bundles`))?.bundles ?? []).find(
          (b) => Number(b?.versionCode) === versionCode,
        );
        if (!existing) throw error;
        console.log(`Bundle versionCode ${versionCode} is already uploaded; assigning to ${track}.`);
      } else {
        throw error;
      }
    }

    const assignAndCommit = async (status) => {
      await api("PUT", `${editPath}/tracks/${encodeURIComponent(track)}`, {
        body: {
          track,
          releases: [
            {
              name: `${version} (${versionCode})`,
              versionCodes: [String(versionCode)],
              status,
            },
          ],
        },
      });
      await api("POST", `${editPath}:commit`);
    };

    let releaseStatus = "completed";
    try {
      await assignAndCommit("completed");
    } catch (error) {
      if (
        (error?.status === 400 || error?.status === 403) &&
        /only releases with status draft may be created on draft app/i.test(
          error?.apiMessage || error?.message || "",
        )
      ) {
        releaseStatus = "draft";
        await assignAndCommit("draft");
      } else {
        throw error;
      }
    }
    committed = true;

    const testingUrl = `https://play.google.com/apps/testing/${packageName}`;
    summary(
      `- **Google Play Testing (${track}, ${releaseStatus})**: Uploaded \`${packageName}\` v${version} (${versionCode}) — [Install via Play Testing](${testingUrl})`,
    );
  } finally {
    if (!committed) {
      await api("DELETE", editPath).catch(() => {});
    }
  }
}

await main();
