import { existsSync, readFileSync } from "node:fs";
import { basename, extname, resolve } from "node:path";
import { openHttpUrl } from "@disposabl/kit/cli";
import { resolveApp } from "./notifications.mjs";

const PUBLISHING_DOCS_URL = "https://www.disposabl.dev/docs/publishing";
const APPLE_REGISTER_BUNDLE_ID_URL =
  "https://developer.apple.com/account/resources/identifiers/add/bundleId";
const APPLE_CREATE_APP_URL = "https://appstoreconnect.apple.com/apps";
const APPLE_OFFICIAL_DOCS_URL =
  "https://developer.apple.com/help/app-store-connect/create-an-app-record/add-a-new-app";
const PLAY_CONSOLE_URL = "https://play.google.com/console";
const PLAY_OFFICIAL_DOCS_URL = "https://developers.google.com/android-publisher/edits";

const CI_BEHAVIOR_NOTE =
  "Disposabl CI does not auto-create store apps or sync TestFlight / Google Play GitHub Actions secrets until you link the app with `disposabl publish connect`. Until linked, native builds succeed and skip store delivery with zero store API calls (and if store secrets were set manually, CI preflight marks delivery as setup required without failing the build).";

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
      if (eq > 0) {
        const raw = token.slice(eq + 1).trim().toLowerCase();
        if (raw === "true" || raw === "1") opts[name] = true;
        else if (raw === "false" || raw === "0") opts[name] = false;
        else throw new Error(`Invalid boolean for ${name}: "${token.slice(eq + 1)}". Use true or false.`);
      } else {
        opts[name] = true;
      }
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

function readSetupManifest(manifestPath, app, appLinks, cwd) {
  const explicit = manifestPath !== undefined;
  if (explicit && !manifestPath.trim()) {
    throw new Error("--manifest cannot be blank.");
  }
  const fullPath = resolve(cwd, explicit ? manifestPath.trim() : "disposabl.json");
  if (!existsSync(fullPath)) {
    if (explicit) throw new Error(`Manifest file not found: ${fullPath}`);
    return null;
  }
  let raw;
  try {
    raw = JSON.parse(readFileSync(fullPath, "utf8"));
  } catch {
    if (explicit) throw new Error(`Invalid JSON in manifest file: ${fullPath}`);
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    if (explicit) throw new Error(`Manifest file must contain a JSON object: ${fullPath}`);
    return null;
  }
  const str = (v) => (typeof v === "string" ? v.trim() : "");
  const name = str(raw.name);
  const scheme = str(raw.scheme);
  const bundleId = str(raw.id);
  const androidId = str(raw.androidId);
  const packageName = androidId || bundleId;
  const platforms = Array.isArray(raw.platforms)
    ? raw.platforms
        .map(str)
        .map((s) => s.toLowerCase())
        .filter(Boolean)
    : [];
  const locale = (str(raw.seo?.locale) || "en-US").replaceAll("_", "-");
  if (!explicit && app) {
    const slug = app.slug?.toLowerCase();
    const candidates = [
      app.packageName,
      appLinks?.apple?.bundleId,
      appLinks?.play?.packageName,
    ]
      .map(str)
      .map((s) => s.toLowerCase())
      .filter(Boolean);
    const localIds = [bundleId, androidId].map((s) => s.toLowerCase()).filter(Boolean);
    const matchesSlug = Boolean(slug && scheme && scheme.toLowerCase() === slug);
    const matchesId = Boolean(candidates.some((id) => localIds.includes(id)));
    if (!matchesSlug && !matchesId) return null;
  }
  return {
    ...(name ? { name } : {}),
    ...(scheme ? { scheme } : {}),
    ...(bundleId ? { bundleId } : {}),
    ...(packageName ? { packageName } : {}),
    ...(platforms.length ? { platforms } : {}),
    locale,
  };
}

function extractStagedField(draft, fields, locale = "en-US") {
  const changes = Array.isArray(draft?.changes) ? draft.changes : [];
  const targetLocale = locale.trim().replaceAll("_", "-").toLowerCase();
  const deletedFields = new Set();
  for (let i = changes.length - 1; i >= 0; i--) {
    const item = changes[i];
    if (!item || !fields.includes(item.field)) continue;
    const itemLocale =
      typeof item.locale === "string"
        ? item.locale.trim().replaceAll("_", "-").toLowerCase()
        : "";
    if (itemLocale && itemLocale !== targetLocale) continue;
    const key = `${item.field}::${itemLocale}`;
    if (item.op === "delete") {
      deletedFields.add(key);
      continue;
    }
    if (deletedFields.has(key)) continue;
    if (typeof item.after === "string" && item.after.trim()) {
      return item.after.trim();
    }
  }
  return "";
}

function isDottedStoreId(value) {
  return (
    typeof value === "string" &&
    /^[a-zA-Z0-9][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9][a-zA-Z0-9_-]*)+$/.test(value.trim())
  );
}

function suggestAppleSku(slug, bundleId, appName, suffix = "ios") {
  const base = (slug || bundleId || appName || "app")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${base || "app"}-${suffix}`;
}

function buildStoreSetupGuide({ store, bin, appSlug, appName, identifier, platforms, locale, data }) {
  const isApple = store === "apple";
  const storeRow = data?.stores?.[store];
  const connected = storeRow?.state?.kind === "connected";
  const status = data ? (connected ? "connected" : "setup_required") : "unknown";
  const accountConnected = data ? Boolean(data.accountReady?.[store]) : null;
  const previewUrl = isApple ? data?.previewUrls?.appStore : data?.previewUrls?.playStore;
  const slugArg = appSlug || "<slug>";
  const idDisplay = identifier || (isApple ? "<bundle-id>" : "<package-name>");
  const nameDisplay = appName || "<App Name>";
  const nextCommand = `${bin} publish connect --app ${slugArg} --store ${store}${identifier ? ` --identifier ${identifier}` : ""}`;

  if (isApple) {
    const applePlatforms =
      platforms.includes("ios") || !platforms.includes("macos")
        ? ["iOS", ...(platforms.includes("macos") ? ["macOS"] : [])]
        : ["macOS"];
    const macosOnly = applePlatforms.length === 1 && applePlatforms[0] === "macOS";
    const sku = suggestAppleSku(appSlug, identifier, appName, macosOnly ? "macos" : "ios");
    return {
      store: "apple",
      status,
      ...(accountConnected !== null ? { accountConnected } : {}),
      autoTriggeredInCi: false,
      bundleId: identifier || null,
      fields: {
        appName: appName || null,
        bundleId: identifier || null,
        sku,
        primaryLocale: locale,
        platforms: applePlatforms,
      },
      urls: {
        registerBundleId: APPLE_REGISTER_BUNDLE_ID_URL,
        createApp: APPLE_CREATE_APP_URL,
        ...(previewUrl ? { preview: previewUrl } : {}),
        docs: `${PUBLISHING_DOCS_URL}#apple-app-store-connect`,
        officialDocs: APPLE_OFFICIAL_DOCS_URL,
      },
      steps: [
        `Register Bundle ID "${idDisplay}" at ${APPLE_REGISTER_BUNDLE_ID_URL} (Explicit App ID for ${applePlatforms.join(" / ")}).`,
        `Open ${APPLE_CREATE_APP_URL}, click + -> New App, and enter Name "${nameDisplay}", Bundle ID "${idDisplay}", Primary Language (${locale}), and SKU "${sku}".`,
        `Link the app in Disposabl: ${nextCommand}`,
        macosOnly
          ? "Run Actions -> Pipeline -> Run workflow (force_native: true) or merge a native change — Disposabl CI builds the signed macOS app while App Store Connect manages store releases."
          : "Run Actions -> Pipeline -> Run workflow (force_native: true) or merge a native change — Disposabl CI preflight will pass and automatically deliver signed builds to TestFlight internal testing.",
      ],
      nextCommand,
    };
  }

  return {
    store: "play",
    status,
    ...(accountConnected !== null ? { accountConnected } : {}),
    autoTriggeredInCi: false,
    packageName: identifier || null,
    fields: {
      appName: appName || null,
      packageName: identifier || null,
      defaultLocale: locale,
      track: "internal",
    },
    urls: {
      createApp: PLAY_CONSOLE_URL,
      ...(previewUrl ? { preview: previewUrl } : {}),
      docs: `${PUBLISHING_DOCS_URL}#google-play-console`,
      officialDocs: PLAY_OFFICIAL_DOCS_URL,
    },
    steps: [
      `Open ${PLAY_CONSOLE_URL}, click Create app, and enter App name "${nameDisplay}" and Default language (${locale}).`,
      `Upload your first signed .aab matching package "${idDisplay}" manually in Play Console -> Testing -> Internal testing -> Create new release (required once before Google's Android Publisher API recognizes the package).`,
      "Confirm your Google Play Service Account has release and store presence permissions in Play Console -> Users and permissions.",
      `Link the app in Disposabl: ${nextCommand}`,
      "Run Actions -> Pipeline -> Run workflow (force_native: true) or merge a native change — Disposabl CI preflight will pass and automatically deliver signed .aab builds to Google Play Internal Testing.",
    ],
    nextCommand,
  };
}

export function formatPublishHelp(bin) {
  return [
    `Usage: ${bin} publish <subcommand> [options]`,
    "",
    "Subcommands:",
    "  setup         [--app <slug|id>] [--store apple|play] [--identifier <id>] [--manifest <path>] [--open]",
    "                                                                Print first-time TestFlight / Google Play setup fields, URLs, and checklist",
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

export async function runPublishCommand({
  bin,
  tail,
  showHelp,
  callApi,
  output,
  cwd = process.cwd(),
  openUrl = openHttpUrl,
}) {
  if (showHelp || !tail.length) {
    console.log(formatPublishHelp(bin));
    return;
  }

  const [sub, ...rest] = tail;

  if (sub === "setup") {
    const { opts, positionals } = parseFlags(rest, {
      "--app": "string",
      "--store": "string",
      "--identifier": "string",
      "--manifest": "string",
      "--open": "boolean",
    });
    if (positionals.length) {
      throw new Error(`Unexpected argument "${positionals[0]}".`);
    }
    if (opts["--app"] !== undefined && !opts["--app"].trim()) {
      throw new Error("--app cannot be blank.");
    }
    if (opts["--identifier"] !== undefined && !opts["--identifier"].trim()) {
      throw new Error("--identifier cannot be blank.");
    }
    const explicitStore = opts["--store"] !== undefined ? normalizeStore(opts["--store"]) : null;
    const explicitId = opts["--identifier"]?.trim() || "";

    let app = null;
    let data = null;
    if (opts["--app"]) {
      app = await resolveApp(opts["--app"], callApi);
      data = await callApi("publish/get", "GET", { appId: app.appId });
    }
    const manifest = readSetupManifest(opts["--manifest"], app, data?.appLinks, cwd);
    if (!app && !manifest) {
      throw new Error(
        "Missing required option --app <slug|id> (or run inside a directory containing disposabl.json).",
      );
    }

    const appSlug = data?.app?.slug || app?.slug || manifest?.scheme || "";
    const baseName = data?.app?.name || app?.name || manifest?.name || "";
    const platforms = manifest?.platforms?.length
      ? manifest.platforms
      : Array.isArray(app?.platforms)
        ? app.platforms.map((p) => String(p).trim().toLowerCase()).filter(Boolean)
        : [];
    const locale = manifest?.locale || "en-US";

    let targetStores;
    if (explicitStore) {
      targetStores = [explicitStore];
    } else if (platforms.length > 0) {
      targetStores = [];
      if (platforms.includes("ios") || platforms.includes("macos")) targetStores.push("apple");
      if (platforms.includes("android")) targetStores.push("play");
    } else {
      targetStores = ["apple", "play"];
    }

    const stores = {};
    for (const store of targetStores) {
      const isApple = store === "apple";
      const stagedName = extractStagedField(
        data?.drafts?.[store],
        isApple ? ["appInfoLocalization.name", "app.name"] : ["listing.title"],
        locale,
      );
      const storeState = data?.stores?.[store]?.state;
      const connectedId =
        storeState?.kind === "connected" && typeof storeState.identifier === "string"
          ? storeState.identifier.trim()
          : "";
      const unlinkedDottedId =
        storeState?.kind !== "connected" &&
        isDottedStoreId(storeState?.identifier) &&
        storeState.identifier.trim().toLowerCase() !== appSlug.toLowerCase()
          ? storeState.identifier.trim()
          : "";
      const identifier =
        explicitId ||
        (isApple ? data?.appLinks?.apple?.bundleId : data?.appLinks?.play?.packageName) ||
        connectedId ||
        (isApple ? manifest?.bundleId : manifest?.packageName) ||
        unlinkedDottedId ||
        (isDottedStoreId(app?.packageName) ? app.packageName.trim() : "") ||
        "";
      stores[store] = buildStoreSetupGuide({
        store,
        bin,
        appSlug,
        appName: stagedName || baseName,
        identifier,
        platforms,
        locale,
        data,
      });
    }

    const openedUrls = [];
    if (opts["--open"]) {
      const toOpen = [];
      if (stores.apple) {
        if (stores.apple.status === "connected") {
          toOpen.push(stores.apple.urls.preview || stores.apple.urls.createApp);
        } else {
          toOpen.push(stores.apple.urls.registerBundleId, stores.apple.urls.createApp);
        }
      }
      if (stores.play) {
        if (stores.play.status === "connected") {
          toOpen.push(stores.play.urls.preview || stores.play.urls.createApp);
        } else {
          toOpen.push(stores.play.urls.createApp);
        }
      }
      for (const u of new Set(toOpen.filter(Boolean))) {
        if (openUrl(u)) openedUrls.push(u);
      }
    }

    const appSummary = {
      ...(app?.appId ? { appId: app.appId } : {}),
      ...(appSlug ? { slug: appSlug } : {}),
      ...(baseName ? { name: baseName } : {}),
    };
    if (explicitStore) {
      return output({
        app: appSummary,
        ciBehavior: CI_BEHAVIOR_NOTE,
        docsUrl: PUBLISHING_DOCS_URL,
        ...stores[explicitStore],
        ...(opts["--open"] ? { openedUrls } : {}),
      });
    }
    return output({
      app: appSummary,
      ciBehavior: CI_BEHAVIOR_NOTE,
      docsUrl: PUBLISHING_DOCS_URL,
      stores,
      ...(opts["--open"] ? { openedUrls } : {}),
    });
  }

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
