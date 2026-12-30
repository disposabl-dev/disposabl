import { readFileSync } from "node:fs";
import { basename, extname, resolve } from "node:path";
import { resolveApp } from "./notifications.mjs";

const MIME_BY_EXT = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
};

function parseFlags(tokens, schema) {
  const opts = {};
  const positionals = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    const name = eq > 0 ? token.slice(0, eq) : token;
    const type = schema[name];
    if (!type) throw new Error(`Unknown option "${name}".`);
    if (type === "boolean") {
      opts[name] = eq > 0 ? token.slice(eq + 1) !== "false" : true;
    } else {
      const value = eq > 0 ? token.slice(eq + 1) : tokens[++i];
      if (value === undefined) throw new Error(`Option ${name} requires a value.`);
      opts[name] = value;
    }
  }
  return { opts, positionals };
}

function normalizeStore(raw) {
  const val = raw?.trim().toLowerCase();
  if (val === "apple" || val === "app-store" || val === "ios") return "apple";
  if (val === "play" || val === "play-store" || val === "android") return "play";
  throw new Error(`Invalid --store "${raw ?? ""}". Choose apple or play.`);
}

export function formatPublishHelp(bin) {
  return [
    `Usage: ${bin} publish <subcommand> [options]`,
    "",
    "Subcommands:",
    "  status        --app <slug|id> [--store apple|play]            Show store sync, drafts, submissions, and review log",
    "  preview       --app <slug|id> [--store apple|play]            Print live App Store & Google Play preview URLs",
    "  connect       --app <slug|id> --store <apple|play> [--identifier <id>]",
    "  sync          --app <slug|id> [--store apple|play]            Pull latest live data from App Store / Play",
    "  stage         --app <slug|id> --store <apple|play> (--field <k> --value <v> | --batch <file.json>)",
    "  upload-media  <upload|replace|delete> --app <slug|id> --store <apple|play> --slot <slot> --locale <bcp47> [file]",
    "  dry-run       --app <slug|id> --store <apple|play> [--remote-validate]",
    "  submit        --app <slug|id> --store <apple|play> [--expected-revision <n>] [--submit-for-review] [--new-version <x.y.z>] [--attach-build <id>] [--changes-not-sent]",
    "  discard       --app <slug|id> --store <apple|play> [--reopen]",
    "  action        --app <slug|id> --store <apple|play> --type <release_now|phased_release|cancel_submission|play_rollout|reply_review> [...]",
    "  comment       --app <slug|id> --store <apple|play> --body <text> [--title <t>] [--submission <id>]",
    "  check         --submission <submissionId>                     Poll store review status immediately",
  ].join("\n");
}

export async function runPublishCommand({ bin, tail, showHelp, callApi, output }) {
  if (showHelp || !tail.length) {
    console.log(formatPublishHelp(bin));
    return;
  }

  const [sub, ...rest] = tail;

  if (sub === "status") {
    const { opts } = parseFlags(rest, { "--app": "string", "--store": "string" });
    const app = await resolveApp(opts["--app"], callApi);
    const data = await callApi("publish/get", "GET", { appId: app.appId });
    if (opts["--store"]) {
      const store = normalizeStore(opts["--store"]);
      return output({
        app: data.app,
        store,
        previewUrl: store === "apple" ? data.previewUrls.appStore : data.previewUrls.playStore,
        accountReady: data.accountReady[store],
        appLink: data.appLinks[store],
        storeState: data.stores[store],
        draft: data.drafts[store],
        submissions: (data.submissions ?? []).filter((s) => s.store === store),
        events: (data.events ?? []).filter((e) => e.store === store),
      });
    }
    return output(data);
  }

  if (sub === "preview") {
    const { opts } = parseFlags(rest, { "--app": "string", "--store": "string" });
    const app = await resolveApp(opts["--app"], callApi);
    const data = await callApi("publish/get", "GET", { appId: app.appId });
    if (opts["--store"]) {
      const store = normalizeStore(opts["--store"]);
      return output({
        appId: app.appId,
        store,
        previewUrl: store === "apple" ? data.previewUrls.appStore : data.previewUrls.playStore,
        connected: data.stores[store]?.state?.kind === "connected",
        stagedCount: data.drafts[store]?.changes?.length ?? 0,
      });
    }
    return output({
      appId: app.appId,
      slug: app.slug,
      previewUrls: data.previewUrls,
      appleConnected: data.stores.apple?.state?.kind === "connected",
      playConnected: data.stores.play?.state?.kind === "connected",
    });
  }

  if (sub === "connect") {
    const { opts } = parseFlags(rest, {
      "--app": "string",
      "--store": "string",
      "--identifier": "string",
    });
    const app = await resolveApp(opts["--app"], callApi);
    const store = normalizeStore(opts["--store"]);
    const res = await callApi("publish/connect", "POST", {
      appId: app.appId,
      store,
      ...(opts["--identifier"] ? { identifier: opts["--identifier"] } : {}),
    });
    if (res && res.ok === false) process.exitCode = 1;
    return output(res);
  }

  if (sub === "sync") {
    const { opts } = parseFlags(rest, { "--app": "string", "--store": "string" });
    const app = await resolveApp(opts["--app"], callApi);
    const res = await callApi("publish/sync", "POST", {
      appId: app.appId,
      ...(opts["--store"] ? { store: normalizeStore(opts["--store"]) } : {}),
    });
    if (res && res.ok === false) process.exitCode = 1;
    return output(res);
  }

  if (sub === "stage") {
    const { opts } = parseFlags(rest, {
      "--app": "string",
      "--store": "string",
      "--field": "string",
      "--value": "string",
      "--value-file": "string",
      "--resource": "string",
      "--locale": "string",
      "--platform": "string",
      "--track": "string",
      "--target-id": "string",
      "--identifier": "string",
      "--batch": "string",
    });
    const app = await resolveApp(opts["--app"], callApi);
    const store = normalizeStore(opts["--store"]);

    let changes;
    if (opts["--batch"]) {
      const raw = readFileSync(resolve(opts["--batch"]), "utf8");
      const parsed = JSON.parse(raw);
      changes = Array.isArray(parsed) ? parsed : parsed?.changes;
      if (!Array.isArray(changes) || changes.length === 0) {
        throw new Error("--batch JSON must be a non-empty array of changes (or { changes: [...] }).");
      }
    } else {
      if (!opts["--field"]) {
        throw new Error("Provide --field <fieldKey> (or --batch <file.json>).");
      }
      const after =
        opts["--value-file"] !== undefined
          ? readFileSync(resolve(opts["--value-file"]), "utf8")
          : opts["--value"];
      if (after === undefined) {
        throw new Error("Provide either --value <text> or --value-file <path>.");
      }
      if (opts["--platform"] !== undefined && !opts["--platform"].trim()) {
        throw new Error("--platform cannot be blank.");
      }
      changes = [
        {
          field: opts["--field"],
          after,
          ...(opts["--resource"] ? { resource: opts["--resource"] } : {}),
          ...(opts["--locale"] ? { locale: opts["--locale"] } : {}),
          ...(opts["--platform"] !== undefined ? { platform: opts["--platform"] } : {}),
          ...(opts["--track"] ? { track: opts["--track"] } : {}),
          ...(opts["--target-id"] ? { targetId: opts["--target-id"] } : {}),
        },
      ];
    }

    return output(
      await callApi("publish/stage", "POST", {
        appId: app.appId,
        store,
        changes,
        ...(opts["--identifier"] ? { identifier: opts["--identifier"] } : {}),
        source: "cli",
      }),
    );
  }

  if (sub === "upload-media") {
    const [mediaOp, ...flagTokens] = rest;
    if (!["upload", "replace", "delete"].includes(mediaOp ?? "")) {
      throw new Error(`Unknown media operation "${mediaOp ?? ""}". Choose upload, replace, or delete.`);
    }
    const { opts, positionals } = parseFlags(flagTokens, {
      "--app": "string",
      "--store": "string",
      "--slot": "string",
      "--locale": "string",
      "--platform": "string",
      "--external-id": "string",
    });
    const app = await resolveApp(opts["--app"], callApi);
    const store = normalizeStore(opts["--store"]);
    if (!opts["--slot"] || !opts["--locale"]) {
      throw new Error("Required: --slot <slotType> --locale <bcp47>.");
    }

    let mediaStorageId;
    let mediaUploadToken;
    let mediaFileName;
    let mediaMimeType;
    if (mediaOp === "upload" || mediaOp === "replace") {
      const filePath = positionals[0];
      if (!filePath) throw new Error(`Media ${mediaOp} requires a local file path.`);
      const fullPath = resolve(filePath);
      const bytes = readFileSync(fullPath);
      mediaFileName = basename(fullPath);
      mediaMimeType = MIME_BY_EXT[extname(fullPath).toLowerCase()] ?? "application/octet-stream";

      const uploaded = await callApi("publish/uploadMedia", "POST", {
        appId: app.appId,
        fileName: mediaFileName,
        mimeType: mediaMimeType,
        dataBase64: bytes.toString("base64"),
      });
      mediaStorageId = uploaded.storageId;
      mediaUploadToken = uploaded.mediaUploadToken;
      mediaMimeType = uploaded.mimeType ?? mediaMimeType;
    }

    const field =
      store === "play" && opts["--slot"] === "icon"
        ? "media.icon"
        : store === "play" && opts["--slot"] === "featureGraphic"
          ? "media.featureGraphic"
          : store === "apple" &&
              !opts["--slot"].startsWith("APP_") &&
              !opts["--slot"].startsWith("IMESSAGE_")
            ? "media.preview"
            : "media.screenshot";

    if (opts["--platform"] !== undefined && !opts["--platform"].trim()) {
      throw new Error("--platform cannot be blank.");
    }
    return output(
      await callApi("publish/stage", "POST", {
        appId: app.appId,
        store,
        changes: [
          {
            resource: "media",
            field,
            op: mediaOp,
            locale: opts["--locale"],
            slotType: opts["--slot"],
            ...(opts["--platform"] !== undefined ? { platform: opts["--platform"] } : {}),
            ...(mediaStorageId ? { mediaStorageId } : {}),
            ...(mediaUploadToken ? { mediaUploadToken } : {}),
            ...(mediaFileName ? { mediaFileName } : {}),
            ...(mediaMimeType ? { mediaMimeType } : {}),
            ...(opts["--external-id"] ? { externalMediaId: opts["--external-id"] } : {}),
          },
        ],
        source: "cli",
      }),
    );
  }

  if (sub === "dry-run") {
    const { opts } = parseFlags(rest, {
      "--app": "string",
      "--store": "string",
      "--remote-validate": "boolean",
    });
    const app = await resolveApp(opts["--app"], callApi);
    const store = normalizeStore(opts["--store"]);
    const res = await callApi("publish/dryRun", "POST", {
      appId: app.appId,
      store,
      remoteValidate: Boolean(opts["--remote-validate"]),
      source: "cli",
    });
    if (res && res.ok === false) process.exitCode = 1;
    return output(res);
  }

  if (sub === "submit") {
    const { opts } = parseFlags(rest, {
      "--app": "string",
      "--store": "string",
      "--dry-run": "boolean",
      "--remote-validate": "boolean",
      "--expected-revision": "string",
      "--submit-for-review": "boolean",
      "--new-version": "string",
      "--attach-build": "string",
      "--changes-not-sent": "boolean",
    });
    const app = await resolveApp(opts["--app"], callApi);
    const store = normalizeStore(opts["--store"]);
    if (opts["--dry-run"]) {
      const res = await callApi("publish/dryRun", "POST", {
        appId: app.appId,
        store,
        remoteValidate: Boolean(opts["--remote-validate"]),
        source: "cli",
      });
      if (res && res.ok === false) process.exitCode = 1;
      return output(res);
    }
    const expectedRevision =
      opts["--expected-revision"] !== undefined ? Number(opts["--expected-revision"]) : undefined;
    if (expectedRevision !== undefined && !Number.isInteger(expectedRevision)) {
      throw new Error("--expected-revision must be an integer.");
    }
    return output(
      await callApi("publish/submit", "POST", {
        appId: app.appId,
        store,
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        ...(opts["--submit-for-review"] ? { submitForReview: true } : {}),
        ...(opts["--new-version"] ? { createNewVersionString: opts["--new-version"] } : {}),
        ...(opts["--attach-build"] ? { attachBuildId: opts["--attach-build"] } : {}),
        ...(opts["--changes-not-sent"] ? { changesNotSentForReview: true } : {}),
      }),
    );
  }

  if (sub === "discard") {
    const { opts } = parseFlags(rest, {
      "--app": "string",
      "--store": "string",
      "--reopen": "boolean",
    });
    const app = await resolveApp(opts["--app"], callApi);
    const store = normalizeStore(opts["--store"]);
    return output(
      await callApi("publish/discard", "POST", {
        appId: app.appId,
        store,
        ...(opts["--reopen"] ? { reopen: true } : {}),
      }),
    );
  }

  if (sub === "action") {
    const { opts } = parseFlags(rest, {
      "--app": "string",
      "--store": "string",
      "--type": "string",
      "--version-id": "string",
      "--phased-release-id": "string",
      "--state": "string",
      "--review-submission-id": "string",
      "--track": "string",
      "--status": "string",
      "--fraction": "string",
      "--changes-not-sent": "boolean",
      "--review-id": "string",
      "--reply": "string",
    });
    const app = await resolveApp(opts["--app"], callApi);
    const store = normalizeStore(opts["--store"]);
    const type = opts["--type"];
    let storeAction;
    if (type === "release_now") {
      if (!opts["--version-id"]) throw new Error("release_now requires --version-id <id>.");
      storeAction = { type, versionId: opts["--version-id"] };
    } else if (type === "phased_release") {
      if (!opts["--version-id"] || !opts["--state"]) {
        throw new Error("phased_release requires --version-id <id> --state <ACTIVE|PAUSED|COMPLETE|INACTIVE>.");
      }
      storeAction = {
        type,
        versionId: opts["--version-id"],
        ...(opts["--phased-release-id"] ? { phasedReleaseId: opts["--phased-release-id"] } : {}),
        state: opts["--state"],
      };
    } else if (type === "cancel_submission") {
      if (!opts["--review-submission-id"]) {
        throw new Error("cancel_submission requires --review-submission-id <id>.");
      }
      storeAction = { type, reviewSubmissionId: opts["--review-submission-id"] };
    } else if (type === "play_rollout") {
      if (!opts["--track"] || !opts["--status"]) {
        throw new Error("play_rollout requires --track <track> --status <inProgress|halted|completed>.");
      }
      storeAction = {
        type,
        track: opts["--track"],
        status: opts["--status"],
        ...(opts["--fraction"] !== undefined ? { userFraction: Number(opts["--fraction"]) } : {}),
        ...(opts["--changes-not-sent"] ? { changesNotSentForReview: true } : {}),
      };
    } else if (type === "reply_review") {
      if (!opts["--review-id"] || !opts["--reply"]) {
        throw new Error("reply_review requires --review-id <id> --reply <text>.");
      }
      storeAction = { type, reviewId: opts["--review-id"], replyText: opts["--reply"] };
    } else {
      throw new Error(
        `Unknown --type "${type ?? ""}". Choose release_now, phased_release, cancel_submission, play_rollout, or reply_review.`,
      );
    }

    return output(
      await callApi("publish/action", "POST", {
        appId: app.appId,
        store,
        storeAction,
      }),
    );
  }

  if (sub === "comment") {
    const { opts } = parseFlags(rest, {
      "--app": "string",
      "--store": "string",
      "--body": "string",
      "--title": "string",
      "--submission": "string",
      "--draft": "string",
    });
    const app = await resolveApp(opts["--app"], callApi);
    const store = normalizeStore(opts["--store"]);
    if (!opts["--body"]) throw new Error("Missing required option --body <text>.");
    return output(
      await callApi("publish/addComment", "POST", {
        appId: app.appId,
        store,
        body: opts["--body"],
        ...(opts["--title"] ? { title: opts["--title"] } : {}),
        ...(opts["--submission"] ? { submissionId: opts["--submission"] } : {}),
        ...(opts["--draft"] ? { draftId: opts["--draft"] } : {}),
        source: "cli",
      }),
    );
  }

  if (sub === "check") {
    const { opts } = parseFlags(rest, { "--submission": "string" });
    if (!opts["--submission"]) throw new Error("Missing required option --submission <id>.");
    const res = await callApi("publish/checkSubmission", "POST", {
      submissionId: opts["--submission"],
    });
    if (res && res.ok === false) process.exitCode = 1;
    return output(res);
  }

  throw new Error(`Unknown publish subcommand "${sub}". Run \`${bin} publish --help\`.`);
}
