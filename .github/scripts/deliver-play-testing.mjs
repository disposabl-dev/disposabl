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
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  PLAY_API_BASE as API_BASE,
  maxSemver,
  mintPlayAccessToken as mintAccessToken,
  readPlayStoreVersionInfoFromEdit,
  resolveStoreVersion,
} from "../../packages/disposabl-kit/scripts/store-version.ts";

function summary(line) {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  }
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
  const floorVersion = maxSemver(project.version || "1.0.0", process.env.APP_VERSION);
  let version = floorVersion;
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
    const playVersionInfo = await readPlayStoreVersionInfoFromEdit(api, editPath).catch(() => null);
    const resolved = await resolveStoreVersion({
      platform: "android",
      floorVersion,
      bundleId: packageName,
      requestedBuildNumber: versionCode,
      cwd: process.cwd(),
      playVersionInfo,
    });
    version = resolved.effectiveVersion;
    const versionNote = `[${resolved.source}] ${resolved.reason}`;
    console.log(`Resolved Play Testing release label ${version} (${versionCode}) ${versionNote}`);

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
      `- **Google Play Testing (${track}, ${releaseStatus})**: Uploaded \`${packageName}\` v${version} (${versionCode}) — ${versionNote} — [Install via Play Testing](${testingUrl})`,
    );
  } finally {
    if (!committed) {
      await api("DELETE", editPath).catch(() => {});
    }
  }
}

await main();
