import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, extname, resolve } from "node:path";

const APPLE_DISPLAY_ALIASES = {
  "iphone-6.9": "APP_IPHONE_69",
  "iphone69": "APP_IPHONE_69",
  "iphone-6.7": "APP_IPHONE_67",
  "iphone67": "APP_IPHONE_67",
  "iphone-6.5": "APP_IPHONE_65",
  "iphone65": "APP_IPHONE_65",
  "iphone-6.1": "APP_IPHONE_61",
  "iphone-5.5": "APP_IPHONE_55",
  "iphone-duo": "APP_IPHONE_DUO",
  "duo": "APP_IPHONE_DUO",
  "iphone-duo-outer": "APP_IPHONE_DUO",
  "iphone-duo-inner": "APP_IPHONE_DUO",
  "ipad-13": "APP_IPAD_PRO_3GEN_129",
  "ipad-12.9": "APP_IPAD_PRO_3GEN_129",
  "ipad-pro-13": "APP_IPAD_PRO_3GEN_129",
  "ipad-11": "APP_IPAD_PRO_11",
  "ipad-pro-11": "APP_IPAD_PRO_11",
  "desktop": "APP_DESKTOP",
  "macos": "APP_DESKTOP",
};

const APPLE_PREVIEW_ALIASES = {
  "iphone-6.9": "IPHONE_67",
  "iphone69": "IPHONE_67",
  "iphone-6.7": "IPHONE_67",
  "iphone67": "IPHONE_67",
  "iphone-6.5": "IPHONE_65",
  "iphone65": "IPHONE_65",
  "iphone-6.1": "IPHONE_61",
  "iphone-5.5": "IPHONE_55",
  "iphone-duo": "IPHONE_DUO",
  "duo": "IPHONE_DUO",
  "ipad-13": "IPAD_PRO_3GEN_129",
  "ipad-12.9": "IPAD_PRO_3GEN_129",
  "ipad-pro-13": "IPAD_PRO_3GEN_129",
  "ipad-11": "IPAD_PRO_11",
};

const PLAY_IMAGE_ALIASES = {
  "phone": "phoneScreenshots",
  "phone-screenshots": "phoneScreenshots",
  "tablet-7": "sevenInchScreenshots",
  "seven-inch": "sevenInchScreenshots",
  "tablet-10": "tenInchScreenshots",
  "ten-inch": "tenInchScreenshots",
  "duo": "tenInchScreenshots",
  "foldable": "sevenInchScreenshots",
  "feature-graphic": "featureGraphic",
  "feature": "featureGraphic",
  "icon": "icon",
  "tv-banner": "tvBanner",
  "wear": "wearScreenshots",
};

function parseFlags(tokens, allowed) {
  const result = {};
  const positionals = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "--") {
      positionals.push(...tokens.slice(i + 1));
      break;
    }
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    const name = eq > 0 ? token.slice(0, eq) : token;
    const spec = allowed[name];
    if (!spec) throw new Error(`Unknown option "${name}".`);
    if (spec === "boolean") {
      result[name] = eq > 0 ? token.slice(eq + 1) !== "false" : true;
    } else if (spec === "array") {
      const val = eq > 0 ? token.slice(eq + 1) : tokens[++i];
      if (val === undefined) throw new Error(`Option ${name} requires a value.`);
      result[name] = [...(result[name] || []), val];
    } else {
      const val = eq > 0 ? token.slice(eq + 1) : tokens[++i];
      if (val === undefined) throw new Error(`Option ${name} requires a value.`);
      result[name] = val;
    }
  }
  return { opts: result, positionals };
}

function readOptionalText(inlineVal, filePath, label) {
  if (filePath) {
    const full = resolve(filePath);
    if (!existsSync(full)) throw new Error(`${label} file not found: ${full}`);
    return readFileSync(full, "utf8").trim();
  }
  return inlineVal;
}

function detectImageMeta(filePath, bytes) {
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return {
      contentType: "image/png",
      width: bytes.readUInt32BE(16),
      height: bytes.readUInt32BE(20),
    };
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    let offset = 2;
    let width = null;
    let height = null;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset++; continue; }
      const marker = bytes[offset + 1];
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        height = bytes.readUInt16BE(offset + 5);
        width = bytes.readUInt16BE(offset + 7);
        break;
      }
      if (marker === 0xd8 || marker === 0xd9) { offset += 2; continue; }
      const len = bytes.readUInt16BE(offset + 2);
      if (len < 2) break;
      offset += 2 + len;
    }
    return { contentType: "image/jpeg", width, height };
  }
  throw new Error(`"${filePath}" is not a valid PNG or JPEG image.`);
}

function detectVideoMeta(filePath, bytes) {
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const ext = extname(filePath).toLowerCase();
    const contentType = ext === ".mov" ? "video/quicktime" : "video/mp4";
    return { contentType };
  }
  throw new Error(`"${filePath}" is not a valid MP4/MOV/M4V video file.`);
}

async function resolveAppId(appRef, callApi) {
  const clean = appRef?.trim();
  if (!clean) throw new Error("Missing required option --app <slug|id>.");
  const apps = await callApi("v2/apps/list", "GET", {});
  const list = Array.isArray(apps) ? apps : [];
  const match = list.find(
    (entry) =>
      entry?.app &&
      (entry.app.appId === clean || entry.app.slug?.toLowerCase() === clean.toLowerCase()),
  );
  if (!match?.app?.appId) {
    throw new Error(`Could not find app "${clean}". Run \`disposabl v2 apps list\` to view your apps.`);
  }
  return match.app.appId;
}

async function stageAsset(callApi, filePath, contentType) {
  const full = resolve(filePath);
  if (!existsSync(full) || !statSync(full).isFile()) {
    throw new Error(`File not found: ${full}`);
  }
  const bytes = readFileSync(full);
  const { uploadUrl, maxBytes } = await callApi("publishing/index/createAssetUploadUrl", "POST", {});
  if (bytes.byteLength > maxBytes) {
    throw new Error(`"${basename(full)}" (${bytes.byteLength} bytes) exceeds max size (${maxBytes} bytes).`);
  }
  const res = await fetch(uploadUrl, {
    method: "POST",
    headers: { "Content-Type": contentType },
    body: bytes,
    signal: AbortSignal.timeout(180_000),
  });
  if (!res.ok) {
    throw new Error(`Failed staging "${basename(full)}" to Disposabl storage (HTTP ${res.status}).`);
  }
  const payload = await res.json().catch(() => null);
  if (!payload?.storageId) {
    throw new Error(`Storage upload for "${basename(full)}" did not return a storageId.`);
  }
  return {
    storageId: payload.storageId,
    fileName: basename(full),
    contentType,
    bytes: bytes.byteLength,
  };
}

function normalizeStore(raw) {
  const clean = raw?.trim().toLowerCase();
  if (clean === "apple" || clean === "ios" || clean === "app-store" || clean === "appstore") return "apple";
  if (clean === "play" || clean === "android" || clean === "google-play" || clean === "googleplay") return "play";
  throw new Error('Specify --store apple or --store play.');
}

function resolveDisplayType(store, raw) {
  const clean = raw?.trim();
  if (!clean) {
    throw new Error(
      store === "apple"
        ? "Missing --display (e.g. iphone-6.9, iphone-duo, ipad-13, APP_IPHONE_69)."
        : "Missing --display (e.g. phone, tablet-7, tablet-10, feature-graphic, icon).",
    );
  }
  const key = clean.toLowerCase();
  if (store === "apple") return APPLE_DISPLAY_ALIASES[key] || clean.toUpperCase();
  return PLAY_IMAGE_ALIASES[key] || clean;
}

function resolvePreviewType(raw) {
  const clean = raw?.trim();
  if (!clean) throw new Error("Missing --display (e.g. iphone-6.9, iphone-6.7, iphone-6.5, iphone-duo, ipad-13).");
  return APPLE_PREVIEW_ALIASES[clean.toLowerCase()] || clean.toUpperCase();
}

const STORE_COMPLIANCE_SCHEMA = [
  { id: "privacy", canonical: "/legal/privacy", aliases: ["/privacy", "/privacy-policy"] },
  {
    id: "terms",
    canonical: "/legal/terms-of-use",
    aliases: ["/legal/terms", "/terms", "/terms-of-use", "/terms-of-service"],
  },
  {
    id: "delete-account",
    canonical: "/legal/delete-account",
    aliases: [
      "/delete-account",
      "/account-deletion",
      "/account/delete",
      "/legal/privacy-request",
      "/privacy-request",
      "/legal/data-deletion",
      "/data-deletion",
    ],
  },
  { id: "support", canonical: "/legal/support", aliases: ["/support", "/help", "/contact"] },
];

function maybeTagSubmittedRelease({ store, versionName, identifier, noTag }) {
  if (noTag) return null;
  const projectPath = resolve("disposabl.json");
  if (!existsSync(projectPath)) return null;
  let project;
  try {
    project = JSON.parse(readFileSync(projectPath, "utf8"));
  } catch {
    return null;
  }
  const expectedId = store === "apple" ? project.id : project.androidId || project.id;
  if (!identifier || !expectedId || identifier !== expectedId) return null;

  const match = /^v?(\d+\.\d+(?:\.\d+)?)$/.exec(String(versionName ?? "").trim());
  if (!match) return null;
  const parts = match[1].split(".");
  const normalized = parts.length === 2 ? `${parts[0]}.${parts[1]}.0` : match[1];
  const tagName = `${store === "apple" ? "ios" : "android"}-v${normalized}`;

  const gitCheck = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (gitCheck.status !== 0) return null;

  const exists = spawnSync("git", ["rev-parse", "--verify", `refs/tags/${tagName}`], {
    stdio: "ignore",
  });
  if (exists.status === 0) return null;

  const created = spawnSync("git", ["tag", "-a", tagName, "-m", `Release ${store} ${normalized}`], {
    encoding: "utf8",
  });
  if (created.status !== 0) {
    console.error(`Note: could not create release tag ${tagName}: ${(created.stderr || "").trim()}`);
    return null;
  }

  const pushed = spawnSync("git", ["push", "origin", `refs/tags/${tagName}`], {
    encoding: "utf8",
  });
  if (pushed.status !== 0) {
    console.error(
      `Created release tag ${tagName} locally (push skipped or failed — run \`git push origin ${tagName}\` so CI uses it for SemVer).`,
    );
    return { tag: tagName, pushed: false };
  }
  console.error(`Tagged and pushed release ${tagName} for automatic Conventional Commits SemVer.`);
  return { tag: tagName, pushed: true };
}

function formatHelp(bin) {
  return [
    `Usage: ${bin} publish <subcommand> [options]`,
    "",
    "Manage App Store & Google Play ASO listings, screenshots (including iPhone Duo),",
    "App Preview videos, and production review submissions directly from the CLI.",
    "",
    "Subcommands:",
    "  status          --app <slug|id>",
    "                  Inspect store configs, live versions, active releases & history",
    "  check-urls      --url <origin> [--aliases]",
    "                  Verify canonical App Store & Google Play compliance URLs return HTTP 200",
    "  logs            --app <slug|id> [--store apple|play] [--email <id>] [--no-fetch]",
    "                  Show release events, store errors & full notification emails (hydrates truncated emails)",
    "  builds          --app <slug|id> [--store apple|play|all]",
    "                  List TestFlight and Google Play Testing builds ready to promote",
    "  inspect-listing --app <slug|id> --store <apple|play> [--locale en-US]",
    "                  Show live store listing copy, screenshot sets & preview sets",
    "  listing         --app <slug|id> --store <apple|play> [metadata flags]",
    "                  Update title, subtitle, promo text, keywords, descriptions, URLs,",
    "                  categories, copyright, Play video URL, What's New & review notes",
    "  screenshots     --app <slug|id> --store <apple|play> --display <type> [--locale en-US]",
    "                  [--version <x.y.z>] [--replace] <file1.png> [file2.png ...]",
    "                  Apple aliases: iphone-6.9, iphone-6.7, iphone-6.5, iphone-duo, ipad-13, desktop",
    "                  Play aliases:  phone, tablet-7, tablet-10, feature-graphic, icon",
    "  video           --app <slug|id> --store <apple|play> [--display <type>] [--locale en-US]",
    "                  [--version <x.y.z>] [--poster-time HH:MM:SS:FF] [--replace] <file.mp4>",
    "                  (For Play, pass --video-url <youtube-url> instead of a file)",
    "  delete-media    --app <slug|id> --store <apple|play> [--kind screenshot|preview] [--asset-id <id>]",
    "                  [--display <type>] [--locale en-US] [--all]",
    "                  Delete a single Apple screenshot/preview or a Play image (or entire set with --all)",
    "  submit          --app <slug|id> --store <apple|play> --version <x.y.z> --build <num>",
    "                  [--build-id <id>] [--locale en-US] [--whats-new <text> | --whats-new-file <path>]",
    "                  [--review-notes <text> | --review-notes-file <path>]",
    "                  [--rollout full|phased|staged_10] [--manual | --auto-publish] [--replace-in-review] [--no-tag]",
    "  sync            --app <slug|id> [--release <id>]",
    "  go-live         --app <slug|id> --release <id>",
    "  cancel          --app <slug|id> --release <id>",
    "  rollout         --app <slug|id> --release <id> --action expand|complete|pause|resume [--percent <n>]",
  ].join("\n");
}

export async function runPublishCommand({ bin, tail, showHelp, callApi, output }) {
  if (showHelp || !tail.length) return console.log(formatHelp(bin));
  const [sub, ...rest] = tail;

  if (sub === "check-urls") {
    const { opts } = parseFlags(rest, { "--url": "string", "--aliases": "boolean" });
    const rawOrigin = opts["--url"]?.trim() || "https://www.disposabl.dev";
    const origin = rawOrigin.replace(/\/+$/, "");
    const includeAliases = Boolean(opts["--aliases"]);
    const paths = STORE_COMPLIANCE_SCHEMA.flatMap((page) =>
      includeAliases
        ? [page.canonical, ...page.aliases].map((path) => ({ id: page.id, path, canonical: path === page.canonical }))
        : [{ id: page.id, path: page.canonical, canonical: true }],
    );
    const checks = [];
    for (const item of paths) {
      const url = `${origin}${item.path}`;
      try {
        const res = await fetch(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(15_000) });
        checks.push({
          id: item.id,
          path: item.path,
          url,
          canonical: item.canonical,
          status: res.status,
          ok: res.status === 200,
        });
      } catch (err) {
        checks.push({
          id: item.id,
          path: item.path,
          url,
          canonical: item.canonical,
          status: 0,
          ok: false,
          error: err?.message || String(err),
        });
      }
    }
    const canonicalUrls = Object.fromEntries(
      STORE_COMPLIANCE_SCHEMA.map((page) => [page.id, `${origin}${page.canonical}`]),
    );
    return output({
      ok: checks.every((c) => c.ok),
      origin,
      canonicalUrls,
      checks,
    });
  }

  if (sub === "status") {
    const { opts } = parseFlags(rest, { "--app": "string" });
    const appId = await resolveAppId(opts["--app"], callApi);
    return output(await callApi("publishing/index/getDetailsForUser", "GET", { appId }));
  }

  if (sub === "logs") {
    const { opts } = parseFlags(rest, {
      "--app": "string",
      "--store": "string",
      "--email": "string",
      "--no-fetch": "boolean",
    });
    const appId = await resolveAppId(opts["--app"], callApi);
    const storeFilter = opts["--store"] ? normalizeStore(opts["--store"]) : null;
    if (opts["--email"]) {
      return output(
        await callApi("publishing/index/getInboxEmailForUser", "POST", {
          appId,
          emailId: opts["--email"],
        }),
      );
    }
    let details = await callApi("publishing/index/getDetailsForUser", "GET", { appId });
    const rawEmails = Array.isArray(details?.inboxEmails) ? details.inboxEmails : [];
    const matchingEmails = storeFilter
      ? rawEmails.filter((m) => !m.store || m.store === storeFilter)
      : rawEmails;
    const emails = [];
    let hydratedAny = false;
    // Hydrate sequentially so CLI key rotation never races across parallel requests.
    for (const mail of matchingEmails.slice(0, 5)) {
      if (!opts["--no-fetch"] && !mail.bodyText && mail.id) {
        console.error(`Loading full email body for ${mail.id} (${mail.subject})...`);
        try {
          const full = await callApi("publishing/index/getInboxEmailForUser", "POST", {
            appId,
            emailId: mail.id,
          });
          if (full?.fetchedFromResend) hydratedAny = true;
          emails.push(full || mail);
          continue;
        } catch (err) {
          emails.push({ ...mail, fetchError: err?.message || String(err) });
          continue;
        }
      }
      emails.push(mail);
    }
    if (hydratedAny) {
      details = await callApi("publishing/index/getDetailsForUser", "GET", { appId });
    }
    const releases = (Array.isArray(details?.releases) ? details.releases : []).filter(
      (r) => !storeFilter || r.store === storeFilter,
    );
    const events = (Array.isArray(details?.events) ? details.events : []).filter(
      (e) => !storeFilter || e.store === storeFilter,
    );
    const tailEmails = matchingEmails.slice(5);
    return output({
      appId,
      ...(storeFilter ? { store: storeFilter } : {}),
      releases,
      events,
      inboxEmails: [...emails, ...tailEmails],
    });
  }

  if (sub === "builds") {
    const { opts } = parseFlags(rest, { "--app": "string", "--store": "string" });
    const appId = await resolveAppId(opts["--app"], callApi);
    const target = (opts["--store"] || "all").toLowerCase();
    if (target === "all") {
      // Run sequentially so CLI key rotation never races across parallel requests.
      const out = {};
      for (const store of ["apple", "play"]) {
        try {
          out[store] = await callApi("publishing/index/listBuildsForUser", "POST", { appId, store });
        } catch (err) {
          out[store] = { error: err?.message || String(err) };
        }
      }
      return output(out);
    }
    const store = normalizeStore(target);
    return output(await callApi("publishing/index/listBuildsForUser", "POST", { appId, store }));
  }

  if (sub === "inspect-listing") {
    const { opts } = parseFlags(rest, { "--app": "string", "--store": "string", "--locale": "string" });
    const appId = await resolveAppId(opts["--app"], callApi);
    const store = normalizeStore(opts["--store"]);
    return output(
      await callApi("publishing/index/inspectListingForUser", "POST", {
        appId,
        store,
        ...(opts["--locale"] ? { locale: opts["--locale"] } : {}),
      }),
    );
  }

  if (sub === "listing") {
    const { opts } = parseFlags(rest, {
      "--app": "string",
      "--store": "string",
      "--locale": "string",
      "--version": "string",
      "--title": "string",
      "--name": "string",
      "--subtitle": "string",
      "--promo": "string",
      "--promotional-text": "string",
      "--short-desc": "string",
      "--short-description": "string",
      "--description": "string",
      "--description-file": "string",
      "--keywords": "string",
      "--whats-new": "string",
      "--whats-new-file": "string",
      "--review-notes": "string",
      "--review-notes-file": "string",
      "--support-url": "string",
      "--marketing-url": "string",
      "--privacy-url": "string",
      "--video-url": "string",
      "--default-language": "string",
      "--track": "string",
      "--version-code": "string",
      "--primary-category": "string",
      "--secondary-category": "string",
      "--copyright": "string",
      "--demo-user": "string",
      "--demo-password": "string",
      "--demo-required": "boolean",
      "--contact-first-name": "string",
      "--contact-last-name": "string",
      "--contact-email": "string",
      "--contact-phone": "string",
      "--contact-website": "string",
    });
    const appId = await resolveAppId(opts["--app"], callApi);
    const store = normalizeStore(opts["--store"]);
    const description = readOptionalText(opts["--description"], opts["--description-file"], "Description");
    const whatsNew = readOptionalText(opts["--whats-new"], opts["--whats-new-file"], "What's New");
    const reviewNotes = readOptionalText(opts["--review-notes"], opts["--review-notes-file"], "Review notes");

    const title = opts["--title"] ?? opts["--name"];
    const promotionalText = opts["--promotional-text"] ?? opts["--promo"];
    const shortDescription = opts["--short-description"] ?? opts["--short-desc"];

    const payload = {
      appId,
      store,
      ...(opts["--locale"] ? { locale: opts["--locale"] } : {}),
      ...(opts["--version"] ? { versionName: opts["--version"] } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(opts["--subtitle"] !== undefined ? { subtitle: opts["--subtitle"] } : {}),
      ...(promotionalText !== undefined ? { promotionalText } : {}),
      ...(shortDescription !== undefined ? { shortDescription } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(opts["--keywords"] !== undefined ? { keywords: opts["--keywords"] } : {}),
      ...(whatsNew !== undefined ? { whatsNew } : {}),
      ...(reviewNotes !== undefined ? { reviewNotes } : {}),
      ...(opts["--support-url"] !== undefined ? { supportUrl: opts["--support-url"] } : {}),
      ...(opts["--marketing-url"] !== undefined ? { marketingUrl: opts["--marketing-url"] } : {}),
      ...(opts["--privacy-url"] !== undefined ? { privacyPolicyUrl: opts["--privacy-url"] } : {}),
      ...(opts["--video-url"] !== undefined ? { videoUrl: opts["--video-url"] } : {}),
      ...(opts["--default-language"] !== undefined ? { defaultLanguage: opts["--default-language"] } : {}),
      ...(opts["--track"] !== undefined ? { track: opts["--track"] } : {}),
      ...(opts["--version-code"] !== undefined ? { versionCode: opts["--version-code"] } : {}),
      ...(opts["--primary-category"] !== undefined ? { primaryCategory: opts["--primary-category"] } : {}),
      ...(opts["--secondary-category"] !== undefined ? { secondaryCategory: opts["--secondary-category"] } : {}),
      ...(opts["--copyright"] !== undefined ? { copyright: opts["--copyright"] } : {}),
      ...(opts["--demo-user"] !== undefined ? { demoAccountName: opts["--demo-user"] } : {}),
      ...(opts["--demo-password"] !== undefined ? { demoAccountPassword: opts["--demo-password"] } : {}),
      ...(opts["--demo-required"] !== undefined ? { demoAccountRequired: opts["--demo-required"] } : {}),
      ...(opts["--contact-first-name"] !== undefined ? { contactFirstName: opts["--contact-first-name"] } : {}),
      ...(opts["--contact-last-name"] !== undefined ? { contactLastName: opts["--contact-last-name"] } : {}),
      ...(opts["--contact-email"] !== undefined ? { contactEmail: opts["--contact-email"] } : {}),
      ...(opts["--contact-phone"] !== undefined ? { contactPhone: opts["--contact-phone"] } : {}),
      ...(opts["--contact-website"] !== undefined ? { contactWebsite: opts["--contact-website"] } : {}),
    };
    return output(await callApi("publishing/index/updateListingForUser", "POST", payload, 120_000));
  }

  if (sub === "screenshots") {
    const { opts, positionals } = parseFlags(rest, {
      "--app": "string",
      "--store": "string",
      "--display": "string",
      "--locale": "string",
      "--version": "string",
      "--replace": "boolean",
      "--file": "array",
    });
    const appId = await resolveAppId(opts["--app"], callApi);
    const store = normalizeStore(opts["--store"]);
    const displayType = resolveDisplayType(store, opts["--display"]);
    const files = [...(opts["--file"] || []), ...positionals];
    if (!files.length) throw new Error("Pass one or more PNG/JPEG screenshot file paths.");

    const assets = [];
    for (const filePath of files) {
      const full = resolve(filePath);
      const bytes = readFileSync(full);
      const meta = detectImageMeta(filePath, bytes);
      console.error(`Staging ${basename(full)} (${meta.width ?? "?"}x${meta.height ?? "?"}, ${Math.round(bytes.byteLength / 1024)} KB)...`);
      const staged = await stageAsset(callApi, full, meta.contentType);
      assets.push({
        storageId: staged.storageId,
        fileName: staged.fileName,
        contentType: staged.contentType,
      });
    }

    return output(
      await callApi(
        "publishing/media/uploadScreenshotsForUser",
        "POST",
        {
          appId,
          store,
          displayType,
          ...(opts["--locale"] ? { locale: opts["--locale"] } : {}),
          ...(opts["--version"] ? { versionName: opts["--version"] } : {}),
          replace: Boolean(opts["--replace"]),
          assets,
        },
        300_000,
      ),
    );
  }

  if (sub === "video") {
    const { opts, positionals } = parseFlags(rest, {
      "--app": "string",
      "--store": "string",
      "--display": "string",
      "--locale": "string",
      "--version": "string",
      "--poster-time": "string",
      "--video-url": "string",
      "--replace": "boolean",
    });
    const appId = await resolveAppId(opts["--app"], callApi);
    const store = normalizeStore(opts["--store"]);
    if (store === "play") {
      if (!opts["--video-url"]) {
        throw new Error("Google Play requires a YouTube promo video URL via --video-url <https://youtu.be/...>.");
      }
      return output(
        await callApi("publishing/index/updateListingForUser", "POST", {
          appId,
          store: "play",
          ...(opts["--locale"] ? { locale: opts["--locale"] } : {}),
          videoUrl: opts["--video-url"],
        }),
      );
    }
    const videoFile = positionals[0];
    if (!videoFile) throw new Error("Provide a local MP4/MOV/M4V video file path.");
    const previewType = resolvePreviewType(opts["--display"]);
    const full = resolve(videoFile);
    const bytes = readFileSync(full);
    const meta = detectVideoMeta(videoFile, bytes);
    console.error(`Staging ${basename(full)} (${Math.round(bytes.byteLength / 1024)} KB, ${meta.contentType})...`);
    const staged = await stageAsset(callApi, full, meta.contentType);
    return output(
      await callApi(
        "publishing/media/uploadVideoForUser",
        "POST",
        {
          appId,
          previewType,
          ...(opts["--locale"] ? { locale: opts["--locale"] } : {}),
          ...(opts["--version"] ? { versionName: opts["--version"] } : {}),
          ...(opts["--poster-time"] ? { previewFrameTimeCode: opts["--poster-time"] } : {}),
          replace: Boolean(opts["--replace"]),
          storageId: staged.storageId,
          fileName: staged.fileName,
        },
        300_000,
      ),
    );
  }

  if (sub === "submit") {
    const { opts } = parseFlags(rest, {
      "--app": "string",
      "--store": "string",
      "--version": "string",
      "--build": "string",
      "--build-id": "string",
      "--locale": "string",
      "--whats-new": "string",
      "--whats-new-file": "string",
      "--review-notes": "string",
      "--review-notes-file": "string",
      "--rollout": "string",
      "--auto-publish": "boolean",
      "--manual": "boolean",
      "--replace-in-review": "boolean",
      "--no-tag": "boolean",
    });
    const appId = await resolveAppId(opts["--app"], callApi);
    const store = normalizeStore(opts["--store"]);
    if (!opts["--version"]) throw new Error("Missing required option --version <x.y.z>.");
    if (!opts["--build"]) throw new Error("Missing required option --build <buildNumber>.");
    const whatsNew = readOptionalText(opts["--whats-new"], opts["--whats-new-file"], "What's New");
    const reviewNotes = readOptionalText(opts["--review-notes"], opts["--review-notes-file"], "Review notes");
    const autoPublish = opts["--manual"] ? false : opts["--auto-publish"] !== undefined ? opts["--auto-publish"] : undefined;

    const submitted = await callApi(
      "publishing/index/publishForUser",
      "POST",
      {
        appId,
        store,
        versionName: opts["--version"],
        buildNumber: opts["--build"],
        ...(opts["--build-id"] ? { buildId: opts["--build-id"] } : {}),
        ...(opts["--locale"] ? { locale: opts["--locale"] } : {}),
        ...(whatsNew !== undefined ? { whatsNew } : {}),
        ...(reviewNotes !== undefined ? { reviewNotes } : {}),
        ...(autoPublish !== undefined ? { autoPublish } : {}),
        ...(opts["--rollout"] ? { rolloutMode: opts["--rollout"] } : {}),
        ...(opts["--replace-in-review"] ? { replaceInReview: true } : {}),
      },
      120_000,
    );
    const releaseTag = maybeTagSubmittedRelease({
      store,
      versionName: submitted?.versionName || opts["--version"],
      identifier: submitted?.identifier,
      noTag: Boolean(opts["--no-tag"]),
    });
    return output(releaseTag ? { ...submitted, releaseTag } : submitted);
  }

  if (sub === "delete-media") {
    const { opts } = parseFlags(rest, {
      "--app": "string",
      "--store": "string",
      "--kind": "string",
      "--asset-id": "string",
      "--image-id": "string",
      "--display": "string",
      "--locale": "string",
      "--all": "boolean",
    });
    const appId = await resolveAppId(opts["--app"], callApi);
    const store = normalizeStore(opts["--store"]);
    const assetId = opts["--asset-id"] ?? opts["--image-id"];
    if (store === "apple") {
      if (!assetId) throw new Error("Missing required option --asset-id <id> for Apple media deletion.");
      const kind = opts["--kind"] === "preview" ? "preview" : "screenshot";
      return output(
        await callApi("publishing/index/deleteMediaAssetForUser", "POST", {
          appId,
          store: "apple",
          kind,
          assetId,
        }),
      );
    }
    const imageType = resolveDisplayType("play", opts["--display"]);
    if (!assetId && !opts["--all"]) {
      throw new Error("Pass --image-id <id> to delete one Play image or --all to clear the set.");
    }
    return output(
      await callApi("publishing/index/deleteMediaAssetForUser", "POST", {
        appId,
        store: "play",
        imageType,
        ...(assetId ? { assetId } : {}),
        ...(opts["--locale"] ? { locale: opts["--locale"] } : {}),
      }),
    );
  }

  if (sub === "sync") {
    const { opts } = parseFlags(rest, { "--app": "string", "--release": "string" });
    const appId = await resolveAppId(opts["--app"], callApi);
    if (opts["--release"]) {
      return output(
        await callApi("publishing/index/syncForUser", "POST", {
          appId,
          releaseId: opts["--release"],
        }),
      );
    }
    return output(await callApi("publishing/index/syncAllForUser", "POST", { appId }));
  }

  if (sub === "go-live" || sub === "cancel") {
    const { opts } = parseFlags(rest, { "--app": "string", "--release": "string" });
    const appId = await resolveAppId(opts["--app"], callApi);
    if (!opts["--release"]) throw new Error("Missing required option --release <id>.");
    const endpoint =
      sub === "go-live" ? "publishing/index/goLiveForUser" : "publishing/index/cancelForUser";
    return output(await callApi(endpoint, "POST", { appId, releaseId: opts["--release"] }));
  }

  if (sub === "rollout") {
    const { opts } = parseFlags(rest, {
      "--app": "string",
      "--release": "string",
      "--action": "string",
      "--percent": "string",
    });
    const appId = await resolveAppId(opts["--app"], callApi);
    if (!opts["--release"]) throw new Error("Missing required option --release <id>.");
    if (!["expand", "complete", "pause", "resume"].includes(opts["--action"])) {
      throw new Error("Specify --action expand|complete|pause|resume.");
    }
    return output(
      await callApi("publishing/index/updateRolloutForUser", "POST", {
        appId,
        releaseId: opts["--release"],
        action: opts["--action"],
        ...(opts["--percent"] ? { percent: Number(opts["--percent"]) } : {}),
      }),
    );
  }

  throw new Error(`Unknown publish subcommand "${sub}". Run \`${bin} publish --help\`.`);
}
