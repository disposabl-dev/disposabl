#!/usr/bin/env bun
// Generated from scripts/canvas/daemon.ts by bun run build:canvas. Do not edit.
// @bun

// @disposabl/kit/canvas/process.mjs
import { spawn } from "child_process";
function killProcessGroup(child, graceMs = 1500) {
  if (!child || !child.pid || child.exitCode !== null)
    return;
  if (process.platform === "win32") {
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      try {
        child.kill();
      } catch {}
    }
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {}
  }
  const timer = setTimeout(() => {
    if (child.exitCode === null) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {}
      }
    }
  }, graceMs);
  timer.unref?.();
}

// @disposabl/kit/canvas/cdp.mjs
import { spawn as spawn2 } from "child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "fs";
import os from "os";
import { basename, join } from "path";
var IS_WIN = process.platform === "win32";
var HEADLESS_SHELL_NAME_RE = /headless[-_]?shell/i;
var FREEZE_STYLE_ID = "__disposabl_cdp_freeze__";
var FREEZE_CSS = `*,*::before,*::after{animation-duration:0.001ms!important;transition-duration:0.001ms!important;scroll-behavior:auto!important}`;
var KEY_DEFINITIONS = {
  Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  Delete: { key: "Delete", code: "Delete", keyCode: 46 },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
  " ": { key: " ", code: "Space", keyCode: 32, text: " " },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  Home: { key: "Home", code: "Home", keyCode: 36 },
  End: { key: "End", code: "End", keyCode: 35 },
  PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
  PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  Shift: { key: "Shift", code: "ShiftLeft", keyCode: 16, modBit: 8 },
  Control: { key: "Control", code: "ControlLeft", keyCode: 17, modBit: 2 },
  Alt: { key: "Alt", code: "AltLeft", keyCode: 18, modBit: 1 },
  Meta: { key: "Meta", code: "MetaLeft", keyCode: 91, modBit: 4 }
};
var MODIFIER_ALIASES = {
  alt: "Alt",
  option: "Alt",
  control: "Control",
  ctrl: "Control",
  meta: "Meta",
  cmd: "Meta",
  command: "Meta",
  shift: "Shift",
  controlormeta: process.platform === "darwin" ? "Meta" : "Control"
};
function parseKeyChord(rawKey) {
  const str = String(rawKey || "Enter");
  if (str === "+")
    return { modifiers: [], mainKey: "+" };
  const parts = [];
  let cur = "";
  for (let i = 0;i < str.length; i++) {
    if (str[i] === "+" && cur.length > 0) {
      parts.push(cur);
      cur = "";
    } else {
      cur += str[i];
    }
  }
  if (cur.length > 0)
    parts.push(cur);
  if (parts.length <= 1)
    return { modifiers: [], mainKey: str };
  const modifiers = [];
  const mainKey = parts.pop();
  for (const part of parts) {
    const canonical = MODIFIER_ALIASES[part.trim().toLowerCase()];
    if (canonical && !modifiers.includes(canonical)) {
      modifiers.push(canonical);
    }
  }
  return { modifiers, mainKey };
}
function resolveSingleKeyDef(keyStr, { hasNonShiftModifier = false, hasShift = false } = {}) {
  if (KEY_DEFINITIONS[keyStr]) {
    const def = KEY_DEFINITIONS[keyStr];
    return hasNonShiftModifier ? { ...def, text: undefined } : def;
  }
  const isSingle = keyStr.length === 1;
  const effectiveKey = isSingle && hasShift && /^[a-z]$/.test(keyStr) ? keyStr.toUpperCase() : keyStr;
  const upper = isSingle ? effectiveKey.toUpperCase() : effectiveKey;
  const code = isSingle ? /^[A-Z]$/.test(upper) ? `Key${upper}` : /^[0-9]$/.test(upper) ? `Digit${upper}` : effectiveKey : effectiveKey;
  const keyCode = isSingle ? upper.charCodeAt(0) : 0;
  return {
    key: effectiveKey,
    code,
    keyCode,
    text: isSingle && !hasNonShiftModifier ? effectiveKey : undefined,
    unmodifiedText: isSingle && !hasNonShiftModifier ? keyStr : undefined
  };
}
function resolveMacEditingCommands(mainKey, mask) {
  if (process.platform !== "darwin")
    return null;
  const hasMeta = Boolean(mask & 4);
  const hasCtrlOrAlt = Boolean(mask & (1 | 2));
  const hasShift = Boolean(mask & 8);
  if (!hasMeta || hasCtrlOrAlt)
    return null;
  const lower = String(mainKey || "").toLowerCase();
  if (!hasShift) {
    if (lower === "a")
      return ["selectAll"];
    if (lower === "c")
      return ["copy"];
    if (lower === "x")
      return ["cut"];
    if (lower === "v")
      return ["paste"];
    if (lower === "z")
      return ["undo"];
  } else if (lower === "z") {
    return ["redo"];
  }
  return null;
}
function parseVersionSegments(name) {
  const cleaned = String(name || "").replace(/^chromium[-_]?(?:headless[-_]?shell)?[-_]?/i, "");
  const parts = cleaned.match(/\d+/g);
  return parts ? parts.map((n) => Number(n)) : [];
}
function compareDirVersionsDesc(a, b) {
  const sa = parseVersionSegments(a);
  const sb = parseVersionSegments(b);
  const len = Math.max(sa.length, sb.length);
  for (let i = 0;i < len; i++) {
    const va = sa[i] ?? 0;
    const vb = sb[i] ?? 0;
    if (va !== vb)
      return vb - va;
  }
  return b.localeCompare(a);
}
function headlessShellCandidatePaths(dir, platform, arch) {
  const exeNames = platform === "win32" ? ["chrome-headless-shell.exe", "headless_shell.exe"] : ["chrome-headless-shell", "headless_shell"];
  const subdirs = platform === "darwin" ? arch === "arm64" ? ["chrome-headless-shell-mac-arm64", "chrome-headless-shell-mac-x64", "chrome-mac", ""] : ["chrome-headless-shell-mac-x64", "chrome-headless-shell-mac-arm64", "chrome-mac", ""] : platform === "win32" ? ["chrome-headless-shell-win64", "chrome-headless-shell-win32", "chrome-win", ""] : ["chrome-headless-shell-linux64", "chrome-linux", ""];
  const candidates = [];
  for (const sub of subdirs) {
    for (const exe of exeNames) {
      candidates.push(sub ? join(dir, sub, exe) : join(dir, exe));
    }
  }
  return candidates;
}
function fullChromiumCacheCandidatePaths(dir, platform, arch) {
  if (platform === "darwin") {
    const subdirs = arch === "arm64" ? ["chrome-mac-arm64", "chrome-mac", "chrome-mac-x64"] : ["chrome-mac-x64", "chrome-mac", "chrome-mac-arm64"];
    const out = [];
    for (const sub of subdirs) {
      out.push(join(dir, sub, "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"), join(dir, sub, "Chromium.app", "Contents", "MacOS", "Chromium"));
    }
    return out;
  }
  if (platform === "win32") {
    return [
      join(dir, "chrome-win", "chrome.exe"),
      join(dir, "chrome-win64", "chrome.exe")
    ];
  }
  return [
    join(dir, "chrome-linux", "chrome"),
    join(dir, "chrome-linux64", "chrome")
  ];
}
function scanCachedHeadlessShell(roots, prefixRe, platform, arch) {
  const seen = new Set;
  for (const root of roots) {
    if (!root || seen.has(root))
      continue;
    seen.add(root);
    if (!existsSync(root))
      continue;
    let entries;
    try {
      entries = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && prefixRe.test(d.name)).map((d) => d.name).sort(compareDirVersionsDesc);
    } catch {
      continue;
    }
    for (const dirName of entries) {
      const fullDir = join(root, dirName);
      for (const candidate of headlessShellCandidatePaths(fullDir, platform, arch)) {
        if (existsSync(candidate))
          return candidate;
      }
      try {
        for (const sub of readdirSync(fullDir, { withFileTypes: true })) {
          if (!sub.isDirectory())
            continue;
          const exe = platform === "win32" ? "chrome-headless-shell.exe" : "chrome-headless-shell";
          const fallback = join(fullDir, sub.name, exe);
          if (existsSync(fallback))
            return fallback;
        }
      } catch {}
    }
  }
  return null;
}
function scanCachedFullChromium(roots, platform, arch) {
  const seen = new Set;
  for (const root of roots) {
    if (!root || seen.has(root))
      continue;
    seen.add(root);
    if (!existsSync(root))
      continue;
    let entries;
    try {
      entries = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && /^chromium-\d+/i.test(d.name)).map((d) => d.name).sort(compareDirVersionsDesc);
    } catch {
      continue;
    }
    for (const dirName of entries) {
      const fullDir = join(root, dirName);
      for (const candidate of fullChromiumCacheCandidatePaths(fullDir, platform, arch)) {
        if (existsSync(candidate))
          return candidate;
      }
    }
  }
  return null;
}
function systemBrowserCandidates(platform, env) {
  if (platform === "darwin") {
    return [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      "/Applications/Arc.app/Contents/MacOS/Arc"
    ];
  }
  if (platform === "win32") {
    return [
      env.PROGRAMFILES && join(env.PROGRAMFILES, "Google/Chrome/Application/chrome.exe"),
      env["PROGRAMFILES(X86)"] && join(env["PROGRAMFILES(X86)"], "Google/Chrome/Application/chrome.exe"),
      env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Google/Chrome/Application/chrome.exe"),
      env.PROGRAMFILES && join(env.PROGRAMFILES, "Microsoft/Edge/Application/msedge.exe"),
      env["PROGRAMFILES(X86)"] && join(env["PROGRAMFILES(X86)"], "Microsoft/Edge/Application/msedge.exe"),
      env.PROGRAMFILES && join(env.PROGRAMFILES, "BraveSoftware/Brave-Browser/Application/brave.exe")
    ].filter(Boolean);
  }
  return [
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/microsoft-edge",
    "/usr/bin/brave-browser"
  ];
}
function findChromiumBinary({
  headless = true,
  platform = process.platform,
  arch = process.arch,
  env = process.env,
  homeDir = os.homedir(),
  systemCandidates = null
} = {}) {
  const override = typeof env?.DISPOSABL_CHROME_BIN === "string" ? env.DISPOSABL_CHROME_BIN.trim() : "";
  if (override && existsSync(override)) {
    const isShell = HEADLESS_SHELL_NAME_RE.test(basename(override));
    if (headless || !isShell) {
      return { executablePath: override, isHeadlessShell: isShell, source: "env" };
    }
  }
  const e2eRoots = [
    env?.E2E_BROWSERS_PATH,
    join(homeDir, "Library", "Caches", "e2e", "browsers"),
    join(homeDir, ".cache", "e2e", "browsers"),
    env?.LOCALAPPDATA && join(env.LOCALAPPDATA, "e2e", "browsers")
  ].filter(Boolean);
  const pwRoots = [
    env?.PLAYWRIGHT_BROWSERS_PATH,
    join(homeDir, "Library", "Caches", "ms-playwright"),
    join(homeDir, ".cache", "ms-playwright"),
    env?.LOCALAPPDATA && join(env.LOCALAPPDATA, "ms-playwright")
  ].filter(Boolean);
  if (headless) {
    const e2eShell = scanCachedHeadlessShell(e2eRoots, /^chromium-headless-shell-/i, platform, arch);
    if (e2eShell) {
      return { executablePath: e2eShell, isHeadlessShell: true, source: "e2e-headless-shell" };
    }
    const pwShell = scanCachedHeadlessShell(pwRoots, /^chromium_headless_shell-/i, platform, arch);
    if (pwShell) {
      return { executablePath: pwShell, isHeadlessShell: true, source: "playwright-headless-shell" };
    }
  }
  const sysList = Array.isArray(systemCandidates) ? systemCandidates : systemBrowserCandidates(platform, env || {});
  const sysHit = sysList.find((p) => p && existsSync(p));
  if (sysHit) {
    return { executablePath: sysHit, isHeadlessShell: false, source: "system" };
  }
  const fullCached = scanCachedFullChromium([...e2eRoots, ...pwRoots], platform, arch);
  if (fullCached) {
    return { executablePath: fullCached, isHeadlessShell: false, source: "cached-chromium" };
  }
  return null;
}
function createTinyEmitter() {
  const map = new Map;
  return {
    on(event, fn) {
      let set = map.get(event);
      if (!set) {
        set = new Set;
        map.set(event, set);
      }
      set.add(fn);
      return this;
    },
    off(event, fn) {
      map.get(event)?.delete(fn);
      return this;
    },
    once(event, fn) {
      const wrapped = (...args) => {
        this.off(event, wrapped);
        fn(...args);
      };
      return this.on(event, wrapped);
    },
    emit(event, ...args) {
      const set = map.get(event);
      if (!set)
        return;
      for (const fn of [...set]) {
        try {
          fn(...args);
        } catch {}
      }
    },
    clear() {
      map.clear();
    }
  };
}
function formatRemoteObject(arg) {
  if (!arg || typeof arg !== "object")
    return "";
  if ("value" in arg && arg.value !== undefined) {
    return typeof arg.value === "string" ? arg.value : JSON.stringify(arg.value);
  }
  if (typeof arg.description === "string")
    return arg.description;
  if (typeof arg.unserializableValue === "string")
    return arg.unserializableValue;
  return String(arg.type || "");
}
function normalizeCookieForCdp(c) {
  if (!c || typeof c !== "object" || !c.name)
    return null;
  const out = {
    name: String(c.name),
    value: String(c.value ?? "")
  };
  if (typeof c.url === "string" && c.url)
    out.url = c.url;
  if (typeof c.domain === "string" && c.domain)
    out.domain = c.domain;
  if (typeof c.path === "string" && c.path)
    out.path = c.path;
  if (!out.url && !out.domain)
    return null;
  if (typeof c.secure === "boolean")
    out.secure = c.secure;
  if (typeof c.httpOnly === "boolean")
    out.httpOnly = c.httpOnly;
  if (c.sameSite === "Strict" || c.sameSite === "Lax" || c.sameSite === "None") {
    out.sameSite = c.sameSite;
  }
  if (typeof c.expires === "number" && Number.isFinite(c.expires) && c.expires > 0) {
    out.expires = c.expires;
  }
  return out;
}
function buildLocalStorageSeedScript(origins) {
  const map = {};
  for (const item of Array.isArray(origins) ? origins : []) {
    if (!item?.origin || !Array.isArray(item.localStorage) || item.localStorage.length === 0) {
      continue;
    }
    const entries = item.localStorage.filter((e) => e && typeof e.name === "string" && typeof e.value === "string").map((e) => [e.name, e.value]);
    if (entries.length > 0)
      map[String(item.origin)] = entries;
  }
  if (Object.keys(map).length === 0)
    return null;
  return `(() => {
    try {
      const map = ${JSON.stringify(map)};
      const entries = map[window.location.origin];
      if (!entries || !entries.length) return;
      const flag = "__disposabl_cdp_ls_seeded__";
      if (window.sessionStorage.getItem(flag) === "1") return;
      for (const [k, v] of entries) window.localStorage.setItem(k, v);
      window.sessionStorage.setItem(flag, "1");
    } catch {}
  })();`;
}
var LOCATOR_RESOLVER_FN = `function __resolveDisposablLocator(spec) {
  const norm = (s) => String(s || "").trim().replace(/\\s+/g, " ").toLowerCase();
  const isVisible = (el) => {
    if (!el || !(el instanceof Element)) return false;
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const isDisabled = (el) => {
    if (!el || !(el instanceof Element)) return true;
    if ("disabled" in el && Boolean(el.disabled)) return true;
    if (el.hasAttribute("disabled")) return true;
    if (String(el.getAttribute("aria-disabled") || "").toLowerCase() === "true") return true;
    if (el.closest('button[disabled], input[disabled], select[disabled], textarea[disabled], [aria-disabled="true"]')) {
      return true;
    }
    const formCtrl = el.closest("button, input, select, textarea");
    if (formCtrl) {
      for (
        let fieldset = formCtrl.closest("fieldset[disabled]");
        fieldset;
        fieldset = fieldset.parentElement?.closest("fieldset[disabled]") || null
      ) {
        const legend = fieldset.querySelector(":scope > legend");
        if (!legend || !legend.contains(formCtrl)) return true;
      }
    }
    return false;
  };
  const isEditable = (el) => {
    if (isDisabled(el)) return false;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      if (el.readOnly || el.hasAttribute("readonly")) return false;
      if (String(el.getAttribute("aria-readonly") || "").toLowerCase() === "true") return false;
      return true;
    }
    if (el.isContentEditable) {
      if (String(el.getAttribute("aria-readonly") || "").toLowerCase() === "true") return false;
      return true;
    }
    return false;
  };
  const getAccessibleName = (el) => {
    const aria = el.getAttribute("aria-label");
    if (aria) return aria;
    const lb = el.getAttribute("aria-labelledby");
    if (lb) {
      const parts = lb.split(/\\s+/).map((id) => document.getElementById(id)?.textContent || "").filter(Boolean);
      if (parts.length) return parts.join(" ");
    }
    if (el.id) {
      const lbl = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (lbl) return lbl.innerText || lbl.textContent || "";
    }
    const wrapLabel = el.closest("label");
    if (wrapLabel && wrapLabel !== el) return wrapLabel.innerText || wrapLabel.textContent || "";
    return el.getAttribute("title") || el.getAttribute("alt") || el.getAttribute("placeholder") || el.innerText || el.textContent || "";
  };
  let matches = [];
  if (spec.kind === "selector") {
    matches = Array.from(document.querySelectorAll(spec.value));
  } else if (spec.kind === "role") {
    const role = String(spec.value || "").toLowerCase();
    const roleSelectors = {
      button: 'button, input[type="button"], input[type="submit"], input[type="reset"], [role="button"]',
      link: 'a[href], [role="link"]',
      textbox: 'input:not([type]), input[type="text"], input[type="email"], input[type="password"], input[type="search"], input[type="url"], input[type="tel"], textarea, [role="textbox"]',
      checkbox: 'input[type="checkbox"], [role="checkbox"]',
      radio: 'input[type="radio"], [role="radio"]',
      combobox: 'select, [role="combobox"]',
      heading: 'h1, h2, h3, h4, h5, h6, [role="heading"]',
      tab: '[role="tab"]',
      tablist: '[role="tablist"]',
      dialog: 'dialog, [role="dialog"]',
      menuitem: '[role="menuitem"]',
      option: 'option, [role="option"]',
      img: 'img, [role="img"]',
      navigation: 'nav, [role="navigation"]',
      main: 'main, [role="main"]',
      list: 'ul, ol, [role="list"]',
      listitem: 'li, [role="listitem"]',
    };
    const sel = roleSelectors[role] || ('[role="' + CSS.escape(role) + '"]');
    matches = Array.from(document.querySelectorAll(sel));
    if (spec.name) {
      const want = norm(spec.name);
      matches = matches.filter((el) => norm(getAccessibleName(el)).includes(want));
    }
  } else if (spec.kind === "label") {
    const want = norm(spec.value);
    const out = [];
    for (const lbl of document.querySelectorAll("label")) {
      if (!norm(lbl.innerText || lbl.textContent).includes(want)) continue;
      if (lbl.htmlFor) {
        const target = document.getElementById(lbl.htmlFor);
        if (target) out.push(target);
      } else {
        const nested = lbl.querySelector("input, textarea, select, button");
        if (nested) out.push(nested);
      }
    }
    for (const el of document.querySelectorAll("[aria-label], [aria-labelledby]")) {
      if (norm(getAccessibleName(el)).includes(want) && !out.includes(el)) out.push(el);
    }
    matches = out;
  } else if (spec.kind === "placeholder") {
    const want = norm(spec.value);
    matches = Array.from(document.querySelectorAll("[placeholder]")).filter((el) =>
      norm(el.getAttribute("placeholder")).includes(want)
    );
  } else if (spec.kind === "text") {
    const want = norm(spec.value);
    const allVisible = Array.from(document.querySelectorAll("*")).filter((el) => {
      if (el.tagName === "SCRIPT" || el.tagName === "STYLE" || el.tagName === "NOSCRIPT") return false;
      if (!isVisible(el)) return false;
      const rawTxt = typeof el.innerText === "string" ? el.innerText : el.textContent;
      const txt = norm(rawTxt);
      return txt && txt.includes(want);
    });
    // Prefer deepest VISIBLE matching elements so hidden descendants never shadow a visible parent.
    matches = allVisible.filter((el) => !allVisible.some((other) => other !== el && el.contains(other)));
  }
  const visible = matches.filter(isVisible);
  const visibleTarget = visible[0] || null;
  return {
    total: matches.length,
    visibleCount: visible.length,
    target: visibleTarget || matches[0] || null,
    visibleTarget,
    targetDisabled: visibleTarget ? isDisabled(visibleTarget) : true,
    targetEditable: visibleTarget ? isEditable(visibleTarget) : false,
  };
}`;

class CdpLocator {
  constructor(page, spec, { firstOnly = false } = {}) {
    this._page = page;
    this._spec = spec;
    this._firstOnly = firstOnly;
  }
  first() {
    return new CdpLocator(this._page, this._spec, { firstOnly: true });
  }
  _describe() {
    return `${this._spec.kind}(${JSON.stringify(this._spec.value)}${this._spec.name ? `, name=${JSON.stringify(this._spec.name)}` : ""})`;
  }
  async _pollState(state, timeout) {
    const deadline = Date.now() + Math.max(100, Number(timeout) || 6000);
    let lastRes = null;
    while (true) {
      const res = await this._page.evaluate(`(spec => { ${LOCATOR_RESOLVER_FN} const r = __resolveDisposablLocator(spec); return { total: r.total, visibleCount: r.visibleCount, targetDisabled: r.targetDisabled, targetEditable: r.targetEditable }; })(${JSON.stringify(this._spec)})`);
      lastRes = res;
      const visibleCount = res?.visibleCount ?? 0;
      const isVis = visibleCount > 0;
      if ((state === "visible" || state === "enabled" || state === "editable") && isVis) {
        if (!this._firstOnly && visibleCount > 1) {
          throw new Error(`Strict mode violation: locator ${this._describe()} resolved to ${visibleCount} visible elements (pass first: true or narrow the locator).`);
        }
        if (state === "visible")
          return true;
        if (state === "enabled" && !res.targetDisabled)
          return true;
        if (state === "editable" && res.targetEditable)
          return true;
      }
      if (state === "hidden" && !isVis)
        return true;
      if (Date.now() >= deadline) {
        if (state === "enabled" && (lastRes?.visibleCount ?? 0) > 0 && lastRes?.targetDisabled) {
          throw new Error(`Timed out waiting for locator ${this._describe()} to be enabled (element is disabled) (${timeout}ms).`);
        }
        if (state === "editable" && (lastRes?.visibleCount ?? 0) > 0 && !lastRes?.targetEditable) {
          throw new Error(`Timed out waiting for locator ${this._describe()} to be editable (element is disabled or read-only) (${timeout}ms).`);
        }
        throw new Error(`Timed out waiting for locator ${this._describe()} to be ${state} (${timeout}ms).`);
      }
      await this._page.waitForTimeout(50);
    }
  }
  async waitFor({ state = "visible", timeout = 6000 } = {}) {
    await this._pollState(state, timeout);
  }
  async _scrollAndBox(timeout, { requireEnabled = false } = {}) {
    await this._pollState(requireEnabled ? "enabled" : "visible", timeout);
    const box = await this._page.evaluate(`((spec, reqEnabled) => {
        ${LOCATOR_RESOLVER_FN}
        const r = __resolveDisposablLocator(spec);
        const el = r.visibleTarget;
        if (!el) return null;
        if (reqEnabled && r.targetDisabled) return { blocked: "disabled" };
        el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        const rect = el.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width, height: rect.height };
      })(${JSON.stringify(this._spec)}, ${JSON.stringify(requireEnabled)})`);
    if (box?.blocked === "disabled") {
      throw new Error(`Locator ${this._describe()} became disabled before click.`);
    }
    if (!box || box.width <= 0 || box.height <= 0) {
      throw new Error(`Locator ${this._describe()} is not visible for pointer action.`);
    }
    return box;
  }
  async click({ timeout = 6000 } = {}) {
    const box = await this._scrollAndBox(timeout, { requireEnabled: true });
    await this._page._send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: box.x,
      y: box.y
    });
    await this._page._send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: box.x,
      y: box.y,
      button: "left",
      clickCount: 1
    });
    await this._page._send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: box.x,
      y: box.y,
      button: "left",
      clickCount: 1
    });
  }
  async hover({ timeout = 6000 } = {}) {
    const box = await this._scrollAndBox(timeout, { requireEnabled: false });
    await this._page._send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: box.x,
      y: box.y
    });
  }
  async fill(value, { timeout = 6000 } = {}) {
    await this._pollState("editable", timeout);
    const text = String(value ?? "");
    const mode = await this._page.evaluate(`((spec, val) => {
        ${LOCATOR_RESOLVER_FN}
        const r = __resolveDisposablLocator(spec);
        const el = r.visibleTarget;
        if (!el) return "missing";
        if (!r.targetEditable) return "not-editable";
        el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        if (typeof el.focus === "function") el.focus();
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          const proto = el instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
          const desc = Object.getOwnPropertyDescriptor(proto, "value");
          if (desc && typeof desc.set === "function") desc.set.call(el, val);
          else el.value = val;
          el.dispatchEvent(new InputEvent("input", { bubbles: true, data: val, inputType: "insertText" }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          return "done";
        }
        if (el.isContentEditable) {
          el.textContent = "";
          return "contenteditable";
        }
        return "unsupported";
      })(${JSON.stringify(this._spec)}, ${JSON.stringify(text)})`);
    if (mode === "missing") {
      throw new Error(`Locator ${this._describe()} not found for fill().`);
    }
    if (mode === "not-editable") {
      throw new Error(`Locator ${this._describe()} is disabled or read-only for fill().`);
    }
    if (mode === "contenteditable") {
      await this._page._send("Input.insertText", { text });
      return;
    }
    if (mode !== "done") {
      throw new Error(`Locator ${this._describe()} is not an editable input element.`);
    }
  }
  async press(key, { timeout = 6000 } = {}) {
    await this._pollState("visible", timeout);
    await this._page.evaluate(`(spec => {
        ${LOCATOR_RESOLVER_FN}
        const r = __resolveDisposablLocator(spec);
        const el = r.visibleTarget;
        if (el && typeof el.focus === "function") el.focus();
      })(${JSON.stringify(this._spec)})`);
    await this._page.keyboard.press(key);
  }
}

class CdpPage {
  constructor(context, { targetId, sessionId, viewport, deviceScaleFactor = 1 }) {
    this._context = context;
    this._browser = context._browser;
    this._targetId = targetId;
    this._sessionId = sessionId;
    this._viewport = viewport || { width: 1440, height: 900 };
    this._dpr = deviceScaleFactor;
    this._url = "about:blank";
    this._closed = false;
    this._emitter = createTinyEmitter();
    this._wsByRequestId = new Map;
    this._inFlight = new Map;
    this._idleWaiters = new Set;
    this._readyState = "loading";
    this._loadWaiters = new Set;
    this._domContentWaiters = new Set;
    this._mainFrameId = targetId || null;
    this._pendingLoaderId = null;
    this._lastNavStatus = null;
    this._unsubscribe = this._browser._registerSession(sessionId, (method, params) => {
      this._handleEvent(method, params);
    });
    this.keyboard = {
      press: async (rawKey) => {
        const { modifiers, mainKey } = parseKeyChord(rawKey);
        let mask = 0;
        const pressedMods = [];
        try {
          for (const modName of modifiers) {
            const modDef = KEY_DEFINITIONS[modName];
            if (!modDef)
              continue;
            mask |= modDef.modBit || 0;
            pressedMods.push(modDef);
            await this._send("Input.dispatchKeyEvent", {
              type: "rawKeyDown",
              key: modDef.key,
              code: modDef.code,
              windowsVirtualKeyCode: modDef.keyCode,
              nativeVirtualKeyCode: modDef.keyCode,
              modifiers: mask
            });
          }
          const hasNonShiftMod = Boolean(mask & (1 | 2 | 4));
          const hasShift = Boolean(mask & 8);
          const def = resolveSingleKeyDef(mainKey, { hasNonShiftModifier: hasNonShiftMod, hasShift });
          const commands = resolveMacEditingCommands(mainKey, mask);
          await this._send("Input.dispatchKeyEvent", {
            type: def.text ? "keyDown" : "rawKeyDown",
            key: def.key,
            code: def.code,
            windowsVirtualKeyCode: def.keyCode,
            nativeVirtualKeyCode: def.keyCode,
            modifiers: mask,
            ...def.text ? { text: def.text, unmodifiedText: def.unmodifiedText ?? def.text } : {},
            ...commands ? { commands } : {}
          });
          await this._send("Input.dispatchKeyEvent", {
            type: "keyUp",
            key: def.key,
            code: def.code,
            windowsVirtualKeyCode: def.keyCode,
            nativeVirtualKeyCode: def.keyCode,
            modifiers: mask
          });
        } finally {
          for (let i = pressedMods.length - 1;i >= 0; i--) {
            const modDef = pressedMods[i];
            mask &= ~(modDef.modBit || 0);
            await this._send("Input.dispatchKeyEvent", {
              type: "keyUp",
              key: modDef.key,
              code: modDef.code,
              windowsVirtualKeyCode: modDef.keyCode,
              nativeVirtualKeyCode: modDef.keyCode,
              modifiers: mask
            }).catch(() => {});
          }
        }
      }
    };
  }
  _send(method, params = {}, timeoutMs = 30000) {
    if (this._closed)
      return Promise.reject(new Error("CDP page is closed."));
    return this._browser.send(method, params, this._sessionId, timeoutMs);
  }
  on(event, fn) {
    this._emitter.on(event, fn);
    return this;
  }
  off(event, fn) {
    this._emitter.off(event, fn);
    return this;
  }
  once(event, fn) {
    this._emitter.once(event, fn);
    return this;
  }
  url() {
    return this._url;
  }
  _notifyIdleWaiters() {
    for (const waiter of this._idleWaiters) {
      waiter.check();
    }
  }
  _handleEvent(method, params = {}) {
    if (method === "Page.frameNavigated") {
      const frame = params.frame;
      if (frame && !frame.parentId) {
        this._readyState = "loading";
        this._mainFrameId = frame.id;
        if (typeof frame.url === "string")
          this._url = frame.url;
      }
      return;
    }
    if (method === "Page.navigatedWithinDocument") {
      if (!this._mainFrameId || params.frameId === this._mainFrameId) {
        if (typeof params.url === "string")
          this._url = params.url;
      }
      return;
    }
    if (method === "Page.domContentEventFired") {
      this._readyState = "interactive";
      for (const fn of [...this._domContentWaiters])
        fn();
      this._domContentWaiters.clear();
      return;
    }
    if (method === "Page.loadEventFired") {
      this._readyState = "complete";
      for (const fn of [...this._loadWaiters])
        fn();
      this._loadWaiters.clear();
      return;
    }
    if (method === "Network.requestWillBeSent") {
      const type = String(params.type || "");
      const reqUrl = String(params.request?.url || "");
      if (type !== "WebSocket" && type !== "EventSource" && !/^(data|blob|about):/i.test(reqUrl) && params.requestId) {
        this._inFlight.set(params.requestId, Date.now());
        this._notifyIdleWaiters();
      }
      return;
    }
    if (method === "Network.responseReceived") {
      const res = params.response || {};
      const mime = String(res.mimeType || "").toLowerCase();
      if (params.requestId && (mime.includes("text/event-stream") || res.status === 101)) {
        this._inFlight.delete(params.requestId);
        this._notifyIdleWaiters();
      }
      const isMainDoc = params.type === "Document" && (this._pendingLoaderId && params.loaderId === this._pendingLoaderId || (!this._mainFrameId || params.frameId === this._mainFrameId));
      if (isMainDoc && typeof res.status === "number") {
        this._lastNavStatus = res.status;
        if (typeof res.url === "string")
          this._url = res.url;
      }
      this._emitter.emit("response", {
        status: () => Number(res.status || 0),
        url: () => String(res.url || "")
      });
      return;
    }
    if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
      if (params.requestId && this._inFlight.delete(params.requestId)) {
        this._notifyIdleWaiters();
      }
      return;
    }
    if (method === "Network.webSocketCreated") {
      const wsEmitter = createTinyEmitter();
      const wsUrl = String(params.url || "");
      const wsObj = {
        url: () => wsUrl,
        on: (ev, fn) => wsEmitter.on(ev, fn),
        off: (ev, fn) => wsEmitter.off(ev, fn),
        once: (ev, fn) => wsEmitter.once(ev, fn),
        _emit: (ev, payload) => wsEmitter.emit(ev, payload)
      };
      this._wsByRequestId.set(params.requestId, wsObj);
      this._emitter.emit("websocket", wsObj);
      return;
    }
    if (method === "Network.webSocketFrameSent") {
      const wsObj = this._wsByRequestId.get(params.requestId);
      wsObj?._emit("framesent", { payload: params.response?.payloadData ?? "" });
      return;
    }
    if (method === "Network.webSocketFrameReceived") {
      const wsObj = this._wsByRequestId.get(params.requestId);
      wsObj?._emit("framereceived", { payload: params.response?.payloadData ?? "" });
      return;
    }
    if (method === "Network.webSocketFrameError") {
      const wsObj = this._wsByRequestId.get(params.requestId);
      wsObj?._emit("socketerror", params.errorMessage || "WebSocket error");
      return;
    }
    if (method === "Network.webSocketClosed") {
      const wsObj = this._wsByRequestId.get(params.requestId);
      this._wsByRequestId.delete(params.requestId);
      wsObj?._emit("close");
      return;
    }
    if (method === "Runtime.consoleAPICalled") {
      const rawType = String(params.type || "log");
      const text = (Array.isArray(params.args) ? params.args : []).map(formatRemoteObject).filter(Boolean).join(" ");
      this._emitter.emit("console", {
        type: () => rawType === "warning" ? "warning" : rawType,
        text: () => text
      });
      return;
    }
    if (method === "Runtime.exceptionThrown") {
      const details = params.exceptionDetails || {};
      const msg = details.exception?.description || details.text || "Uncaught page exception";
      this._emitter.emit("pageerror", new Error(String(msg)));
    }
  }
  async waitForLoadState(state = "load", { timeout = 5000 } = {}) {
    const ms = Math.max(50, Number(timeout) || 5000);
    if (this._closed)
      throw new Error("CDP page closed.");
    if (state === "load" || state === "domcontentloaded") {
      const dom = state === "domcontentloaded";
      if (this._readyState === "complete" || dom && this._readyState === "interactive")
        return;
      const waiters = dom ? this._domContentWaiters : this._loadWaiters;
      return new Promise((resolve, reject) => {
        const finish = (err) => {
          clearTimeout(timer);
          waiters.delete(finish);
          if (err)
            reject(err);
          else
            resolve();
        };
        const timer = setTimeout(() => finish(new Error(`Timed out waiting for ${state}`)), ms);
        timer.unref?.();
        waiters.add(finish);
      });
    }
    if (state === "networkidle") {
      const quietMs = Math.min(500, ms);
      await new Promise((resolve, reject) => {
        let finished = false;
        let quietTimer = null;
        const finish = (err) => {
          if (finished)
            return;
          finished = true;
          if (quietTimer)
            clearTimeout(quietTimer);
          clearTimeout(hardTimer);
          this._idleWaiters.delete(waiter);
          if (err)
            reject(err);
          else
            resolve();
        };
        const waiter = {
          abort: (err) => finish(err),
          check: () => {
            if (this._inFlight.size === 0) {
              if (!quietTimer) {
                quietTimer = setTimeout(() => finish(), quietMs);
                quietTimer.unref?.();
              }
            } else if (quietTimer) {
              clearTimeout(quietTimer);
              quietTimer = null;
            }
          }
        };
        const hardTimer = setTimeout(() => finish(new Error("Timed out waiting for networkidle")), ms);
        hardTimer.unref?.();
        this._idleWaiters.add(waiter);
        waiter.check();
      });
    }
  }
  async goto(url, { waitUntil = "load", timeout = 12000 } = {}) {
    const ms = Math.max(500, Number(timeout) || 12000);
    this._lastNavStatus = null;
    this._pendingLoaderId = null;
    let cancelWait = () => {};
    const waitPromise = new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        this._loadWaiters.delete(onDone);
        this._domContentWaiters.delete(onDone);
      };
      const finish = (err) => {
        if (settled)
          return;
        settled = true;
        cleanup();
        if (err)
          reject(err);
        else
          resolve();
      };
      cancelWait = () => {
        if (settled)
          return;
        settled = true;
        cleanup();
        resolve();
      };
      const onDone = (err) => finish(err);
      const timer = setTimeout(() => finish(new Error(`Timed out navigating to ${url}`)), ms);
      timer.unref?.();
      if (waitUntil === "domcontentloaded")
        this._domContentWaiters.add(onDone);
      else
        this._loadWaiters.add(onDone);
    });
    waitPromise.catch(() => {});
    let nav;
    try {
      nav = await this._send("Page.navigate", { url }, ms);
    } catch (err) {
      cancelWait();
      throw err;
    }
    if (nav?.errorText) {
      cancelWait();
      throw new Error(`Navigation to ${url} failed: ${nav.errorText}`);
    }
    if (nav?.frameId)
      this._mainFrameId = nav.frameId;
    if (nav?.loaderId)
      this._pendingLoaderId = nav.loaderId;
    this._url = url;
    if (!nav?.loaderId) {
      cancelWait();
    } else {
      await waitPromise;
    }
    if (waitUntil === "networkidle")
      await this.waitForLoadState("networkidle", { timeout: ms });
    const liveHref = await this.evaluate("window.location.href").catch(() => null);
    if (typeof liveHref === "string" && liveHref)
      this._url = liveHref;
    const status = this._lastNavStatus ?? 200;
    const finalUrl = this._url;
    return {
      status: () => status,
      url: () => finalUrl
    };
  }
  async title() {
    const val = await this.evaluate("document.title");
    return typeof val === "string" ? val : "";
  }
  async bringToFront() {
    await this._send("Page.bringToFront");
  }
  async setViewportSize({ width, height }) {
    await this._send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: this._dpr,
      mobile: Boolean(this._context._opts.isMobile)
    });
    this._viewport = { width, height };
  }
  async evaluate(fnOrExpr, arg) {
    const expression = typeof fnOrExpr === "function" ? `(${fnOrExpr.toString()})(${arg !== undefined ? JSON.stringify(arg) : ""})` : String(fnOrExpr);
    const res = await this._send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res?.exceptionDetails) {
      const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text || "Evaluation failed";
      throw new Error(String(msg));
    }
    return res?.result?.value;
  }
  async waitForTimeout(ms) {
    await new Promise((r) => {
      const t = setTimeout(r, Math.max(0, Number(ms) || 0));
      t.unref?.();
    });
  }
  async freezeAnimations() {
    await this.evaluate(`((id, css) => {
        if (document.getElementById(id)) return;
        const s = document.createElement("style");
        s.id = id;
        s.textContent = css;
        (document.head || document.documentElement).appendChild(s);
      })(${JSON.stringify(FREEZE_STYLE_ID)}, ${JSON.stringify(FREEZE_CSS)})`).catch(() => {});
  }
  async screenshot({ type = "png", quality, fullPage = false, clip = null, animations, optimizeForSpeed } = {}) {
    if (animations === "disabled")
      await this.freezeAnimations();
    const optSpeed = typeof optimizeForSpeed === "boolean" ? optimizeForSpeed : !this._browser.isHeadlessShell;
    let params;
    if (clip) {
      params = {
        format: "png",
        captureBeyondViewport: true,
        fromSurface: true,
        optimizeForSpeed: optSpeed,
        clip: {
          x: Number(clip.x) || 0,
          y: Number(clip.y) || 0,
          width: Math.max(1, Number(clip.width) || this._viewport.width),
          height: Math.max(1, Number(clip.height) || this._viewport.height),
          scale: 1
        }
      };
    } else if (fullPage) {
      const width = this._viewport.width;
      let height = this._viewport.height;
      const docHeight = await this.evaluate("Math.max(document.documentElement?.scrollHeight || 0, document.body?.scrollHeight || 0, window.innerHeight || 0)").catch(() => null);
      if (typeof docHeight === "number" && Number.isFinite(docHeight) && docHeight > height) {
        height = Math.ceil(docHeight);
      } else {
        try {
          const metrics = await this._send("Page.getLayoutMetrics");
          const content = metrics?.cssContentSize || metrics?.contentSize;
          if (content?.height > height)
            height = Math.ceil(content.height);
        } catch {}
      }
      params = {
        format: "png",
        captureBeyondViewport: true,
        fromSurface: true,
        optimizeForSpeed: optSpeed,
        clip: { x: 0, y: 0, width, height, scale: 1 }
      };
    } else {
      params = {
        format: "png",
        fromSurface: true,
        optimizeForSpeed: optSpeed
      };
    }
    if (type === "jpeg") {
      params.format = "jpeg";
      if (quality !== undefined)
        params.quality = quality;
    }
    const res = await this._send("Page.captureScreenshot", params);
    if (!res?.data)
      throw new Error("Page.captureScreenshot returned empty image data.");
    return Buffer.from(res.data, "base64");
  }
  locator(selector) {
    return new CdpLocator(this, { kind: "selector", value: String(selector) });
  }
  getByRole(role, opts = {}) {
    return new CdpLocator(this, {
      kind: "role",
      value: String(role),
      ...opts?.name ? { name: String(opts.name) } : {}
    });
  }
  getByLabel(label) {
    return new CdpLocator(this, { kind: "label", value: String(label) });
  }
  getByPlaceholder(placeholder) {
    return new CdpLocator(this, { kind: "placeholder", value: String(placeholder) });
  }
  getByText(text) {
    return new CdpLocator(this, { kind: "text", value: String(text) });
  }
  _markClosed() {
    if (this._closed)
      return;
    this._closed = true;
    const closedErr = new Error("CDP page closed.");
    for (const fn of [...this._loadWaiters])
      fn(closedErr);
    this._loadWaiters.clear();
    for (const fn of [...this._domContentWaiters])
      fn(closedErr);
    this._domContentWaiters.clear();
    for (const waiter of [...this._idleWaiters])
      waiter.abort?.(closedErr);
    this._idleWaiters.clear();
    this._unsubscribe?.();
    this._wsByRequestId.clear();
    this._inFlight.clear();
    this._context._pages.delete(this);
    this._emitter.emit("close");
    this._emitter.clear();
  }
  async close() {
    if (this._closed)
      return;
    const targetId = this._targetId;
    this._markClosed();
    if (this._browser.isConnected()) {
      await this._browser.send("Target.closeTarget", { targetId }).catch(() => {});
    }
  }
}

class CdpContext {
  constructor(browser, browserContextId, opts = {}) {
    this._browser = browser;
    this._browserContextId = browserContextId;
    this._opts = opts;
    this._pages = new Set;
    this._hadPages = false;
    this._closed = false;
  }
  async newCDPSession(page) {
    if (this._closed || !this._pages.has(page))
      throw new Error("CDP page is closed or foreign.");
    const browser = this._browser;
    const { sessionId } = await browser.send("Target.attachToTarget", {
      targetId: page._targetId,
      flatten: true
    });
    const events = createTinyEmitter();
    const unsubscribe = browser._registerSession(sessionId, (method, params) => events.emit(method, params));
    let detached = false;
    const release = () => {
      detached = true;
      unsubscribe();
      events.clear();
      page.off("close", release);
    };
    const detach = async () => {
      if (detached)
        return;
      release();
      await browser.send("Target.detachFromTarget", { sessionId }, null, 3000);
    };
    if (this._closed || page._closed) {
      await detach().catch(() => {});
      throw new Error("CDP page closed during attach.");
    }
    page.on("close", release);
    return {
      on: (method, fn) => events.on(method, fn),
      send: async (method, params) => {
        if (detached)
          throw new Error("CDP session detached.");
        return browser.send(method, params, sessionId);
      },
      detach
    };
  }
  async newPage() {
    if (this._closed)
      throw new Error("CDP context is closed.");
    const { targetId } = await this._browser.send("Target.createTarget", {
      url: "about:blank",
      browserContextId: this._browserContextId
    });
    const { sessionId } = await this._browser.send("Target.attachToTarget", {
      targetId,
      flatten: true
    });
    const vp = this._opts.viewport || { width: 1440, height: 900 };
    const dpr = Number(this._opts.deviceScaleFactor) || 1;
    const page = new CdpPage(this, {
      targetId,
      sessionId,
      viewport: vp,
      deviceScaleFactor: dpr
    });
    this._pages.add(page);
    this._hadPages = true;
    try {
      const setupCalls = [
        page._send("Page.enable"),
        page._send("Runtime.enable"),
        page._send("Network.enable"),
        page.setViewportSize(vp)
      ];
      if (this._opts.hasTouch) {
        setupCalls.push(page._send("Emulation.setTouchEmulationEnabled", { enabled: true }));
      }
      if (this._opts.colorScheme === "light" || this._opts.colorScheme === "dark") {
        setupCalls.push(page._send("Emulation.setEmulatedMedia", {
          features: [{ name: "prefers-color-scheme", value: this._opts.colorScheme }]
        }));
      }
      if (this._opts.ignoreHTTPSErrors) {
        setupCalls.push(page._send("Security.setIgnoreCertificateErrors", { ignore: true }).catch(() => {}));
      }
      const ss = this._opts.storageState;
      if (ss && typeof ss === "object") {
        const cookies = (Array.isArray(ss.cookies) ? ss.cookies : []).map(normalizeCookieForCdp).filter(Boolean);
        if (cookies.length > 0) {
          setupCalls.push(page._send("Network.setCookies", { cookies }));
        }
        const lsScript = buildLocalStorageSeedScript(ss.origins);
        if (lsScript) {
          setupCalls.push(page._send("Page.addScriptToEvaluateOnNewDocument", { source: lsScript }));
        }
      }
      await Promise.all(setupCalls);
      return page;
    } catch (err) {
      await page.close().catch(() => {});
      throw err;
    }
  }
  async storageState() {
    const assertOpen = () => {
      if (this._closed || !this._browser.isConnected()) {
        throw new Error("CDP context or browser is closed.");
      }
      if (this._hadPages && this._pages.size === 0) {
        throw new Error("All pages in CDP context are closed.");
      }
    };
    assertOpen();
    let cookies = [];
    try {
      const res = await this._browser.send("Storage.getCookies", {
        browserContextId: this._browserContextId
      });
      if (Array.isArray(res?.cookies))
        cookies = res.cookies;
    } catch (err) {
      assertOpen();
      const firstPage = this._pages.values().next().value;
      if (!firstPage || firstPage._closed)
        throw err;
      const res = await firstPage._send("Network.getAllCookies");
      if (Array.isArray(res?.cookies))
        cookies = res.cookies;
    }
    assertOpen();
    const originMap = new Map;
    for (const page of [...this._pages]) {
      if (page._closed)
        continue;
      let snap = null;
      try {
        snap = await page.evaluate(`(() => {
            try {
              const origin = window.location.origin;
              if (!origin || origin === "null" || !/^https?:\\/\\//i.test(origin)) return null;
              const items = [];
              for (let i = 0; i < window.localStorage.length; i++) {
                const name = window.localStorage.key(i);
                if (name !== null) items.push({ name, value: String(window.localStorage.getItem(name) ?? "") });
              }
              return { origin, localStorage: items };
            } catch {
              return null;
            }
          })()`);
      } catch (err) {
        if (this._closed || !this._browser.isConnected() || page._closed)
          throw err;
        snap = null;
      }
      if (snap?.origin && Array.isArray(snap.localStorage)) {
        originMap.set(snap.origin, snap);
      }
    }
    assertOpen();
    return {
      cookies,
      origins: [...originMap.values()]
    };
  }
  async close() {
    if (this._closed)
      return;
    this._closed = true;
    this._browser._contexts.delete(this);
    const pages = [...this._pages];
    this._pages.clear();
    await Promise.allSettled(pages.map((p) => p.close().catch(() => {})));
    if (this._browser.isConnected()) {
      await this._browser.send("Target.disposeBrowserContext", { browserContextId: this._browserContextId }).catch(() => {});
    }
  }
}

class CdpBrowser {
  constructor({
    ws,
    child = null,
    userDataDir = null,
    isHeadlessShell = false,
    executablePath = null,
    signal = null
  }) {
    this._ws = ws;
    this._child = child;
    this._userDataDir = userDataDir;
    this.isHeadlessShell = Boolean(isHeadlessShell);
    this.executablePath = executablePath;
    this._nextId = 0;
    this._pending = new Map;
    this._sessionHandlers = new Map;
    this._contexts = new Set;
    this._emitter = createTinyEmitter();
    this._connected = true;
    this._closing = false;
    this._closed = false;
    this._closePromise = null;
    this._signal = signal;
    this._onAbort = () => {
      this.close().catch(() => {});
    };
    if (this._signal) {
      if (this._signal.aborted) {
        this.close().catch(() => {});
      } else {
        this._signal.addEventListener("abort", this._onAbort, { once: true });
      }
    }
    const onMessage = (ev) => {
      let msg;
      try {
        const raw = typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8");
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (typeof msg.id === "number") {
        const entry = this._pending.get(msg.id);
        if (!entry)
          return;
        this._pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          entry.resolve(msg.result ?? {});
        }
        return;
      }
      if (typeof msg.method === "string") {
        if (msg.method === "Target.detachedFromTarget" && msg.params?.sessionId) {
          const { sessionId } = msg.params;
          this._sessionHandlers.delete(sessionId);
          for (const [id, entry] of this._pending) {
            if (entry.sessionId !== sessionId)
              continue;
            clearTimeout(entry.timer);
            this._pending.delete(id);
            entry.reject(new Error("CDP session detached."));
          }
        }
        if (msg.method === "Target.targetDestroyed" && msg.params?.targetId) {
          for (const ctx of this._contexts) {
            for (const page of [...ctx._pages]) {
              if (page._targetId === msg.params.targetId)
                page._markClosed();
            }
          }
        }
        const key = msg.sessionId || "__browser__";
        const handlers = this._sessionHandlers.get(key);
        if (handlers) {
          for (const fn of [...handlers]) {
            try {
              fn(msg.method, msg.params || {});
            } catch {}
          }
        }
      }
    };
    const onDisconnect = () => {
      if (!this._connected)
        return;
      this._connected = false;
      for (const [id, entry] of this._pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error("CDP WebSocket connection closed."));
        this._pending.delete(id);
      }
      for (const ctx of this._contexts) {
        for (const page of [...ctx._pages]) {
          page._markClosed();
        }
      }
      this._emitter.emit("disconnected");
    };
    ws.addEventListener("message", onMessage);
    ws.addEventListener("close", onDisconnect);
    ws.addEventListener("error", onDisconnect);
    child?.once?.("exit", onDisconnect);
  }
  on(event, fn) {
    this._emitter.on(event, fn);
    return this;
  }
  once(event, fn) {
    this._emitter.once(event, fn);
    return this;
  }
  off(event, fn) {
    this._emitter.off(event, fn);
    return this;
  }
  isConnected() {
    return Boolean(!this._closed && !this._closing && this._connected && this._ws && this._ws.readyState === 1);
  }
  _registerSession(sessionId, handler) {
    let set = this._sessionHandlers.get(sessionId);
    if (!set) {
      set = new Set;
      this._sessionHandlers.set(sessionId, set);
    }
    set.add(handler);
    return () => {
      set.delete(handler);
      if (set.size === 0)
        this._sessionHandlers.delete(sessionId);
    };
  }
  _sendRaw(method, params = {}, sessionId = null, timeoutMs = 30000) {
    if (this._closed || !this._connected || !this._ws || this._ws.readyState !== 1) {
      return Promise.reject(new Error(`CDP browser is not connected (calling ${method}).`));
    }
    const id = ++this._nextId;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this._pending.delete(id)) {
          reject(new Error(`CDP command ${method} timed out after ${timeoutMs}ms.`));
        }
      }, timeoutMs);
      timer.unref?.();
      this._pending.set(id, { resolve, reject, timer, sessionId });
      try {
        this._ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this._pending.delete(id);
        reject(err);
      }
    });
  }
  send(method, params = {}, sessionId = null, timeoutMs = 30000) {
    if (!this.isConnected()) {
      return Promise.reject(new Error(`CDP browser is not connected (calling ${method}).`));
    }
    return this._sendRaw(method, params, sessionId, timeoutMs);
  }
  async newContext(opts = {}) {
    if (this._closed || this._closing)
      throw new Error("CDP browser is closed.");
    const { browserContextId } = await this.send("Target.createBrowserContext", {
      disposeOnDetach: true
    });
    const ctx = new CdpContext(this, browserContextId, opts);
    this._contexts.add(ctx);
    return ctx;
  }
  close() {
    if (this._closePromise)
      return this._closePromise;
    this._closing = true;
    this._signal?.removeEventListener("abort", this._onAbort);
    this._closePromise = (async () => {
      if (!this._closed && this._connected && this._ws && this._ws.readyState === 1) {
        await this._sendRaw("Browser.close", {}, null, 500).catch(() => {});
      }
      this._closed = true;
      this._connected = false;
      for (const [id, entry] of this._pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error("CDP browser closed."));
        this._pending.delete(id);
      }
      try {
        this._ws?.close?.();
      } catch {}
      if (this._child && this._child.exitCode === null) {
        const exited = new Promise((resolve) => {
          const t = setTimeout(resolve, 1800);
          t.unref?.();
          this._child.once("exit", () => {
            clearTimeout(t);
            resolve();
          });
        });
        killProcessGroup(this._child);
        await exited;
      }
      if (this._userDataDir) {
        try {
          rmSync(this._userDataDir, { recursive: true, force: true });
        } catch {}
      }
      this._emitter.clear();
    })();
    return this._closePromise;
  }
}
function connectWebSocket(wsUrl, timeoutMs = 1e4, signal = null) {
  return new Promise((resolve, reject) => {
    const WS = globalThis.WebSocket;
    if (!WS)
      return reject(new Error("WebSocket is not available in this runtime."));
    if (signal?.aborted)
      return reject(new Error("CDP browser launch aborted."));
    let settled = false;
    const ws = new WS(wsUrl);
    const finish = (err, val) => {
      if (settled)
        return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (err) {
        try {
          ws.close();
        } catch {}
        reject(err);
      } else {
        resolve(val);
      }
    };
    const onAbort = () => finish(new Error("CDP browser launch aborted."));
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => finish(new Error("Timed out connecting to Chromium CDP socket.")), timeoutMs);
    timer.unref?.();
    ws.addEventListener("open", () => finish(null, ws), { once: true });
    ws.addEventListener("error", () => finish(new Error(`Failed connecting to CDP WebSocket at ${wsUrl}`)), {
      once: true
    });
  });
}
async function launchCdpBrowser({
  headless = true,
  spki = null,
  extraArgs = [],
  executablePath = null,
  isHeadlessShell = null,
  timeoutMs = 15000,
  signal = null,
  env = process.env
} = {}) {
  if (signal?.aborted)
    throw new Error("CDP browser launch aborted.");
  const discovered = executablePath ? {
    executablePath,
    isHeadlessShell: typeof isHeadlessShell === "boolean" ? isHeadlessShell : HEADLESS_SHELL_NAME_RE.test(basename(executablePath)),
    source: "explicit"
  } : findChromiumBinary({ headless, env });
  if (!discovered?.executablePath) {
    throw new Error("Could not find a Chromium or Chrome binary. Install Google Chrome or set DISPOSABL_CHROME_BIN.");
  }
  const userDataDir = mkdtempSync(join(os.tmpdir(), "disposabl-cdp-"));
  const baseFlags = [
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-sync",
    "--disable-extensions",
    "--disable-component-update",
    "--metrics-recording-only",
    "--password-store=basic",
    "--use-mock-keychain"
  ];
  const modeFlags = headless ? discovered.isHeadlessShell ? [] : ["--headless=new"] : [];
  const spkiFlags = spki && !extraArgs.some((a) => a.startsWith("--ignore-certificate-errors-spki-list=")) ? [`--ignore-certificate-errors-spki-list=${spki}`] : [];
  const args = [...baseFlags, ...modeFlags, ...extraArgs, ...spkiFlags];
  const child = spawn2(discovered.executablePath, args, {
    detached: !IS_WIN,
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
    env
  });
  const cleanupFailedLaunch = () => {
    killProcessGroup(child);
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  };
  let wsUrl;
  try {
    wsUrl = await new Promise((resolveUrl, rejectUrl) => {
      let settled = false;
      let stderrTail = "";
      const finish = (err, val) => {
        if (settled)
          return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        child.stderr?.off("data", onStderr);
        child.stderr?.resume?.();
        child.off("error", onError);
        child.off("exit", onExit);
        if (err)
          rejectUrl(err);
        else
          resolveUrl(val);
      };
      const onStderr = (chunk) => {
        stderrTail = (stderrTail + String(chunk)).slice(-4096);
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderrTail);
        if (m)
          finish(null, m[1]);
      };
      const onError = (err) => finish(err);
      const onExit = (code, sig) => {
        const tail = stderrTail.trim().split(/\r?\n/).slice(-4).join(" | ").slice(0, 260);
        finish(new Error(`Chromium exited before DevTools ready (code=${code ?? "null"}, signal=${sig ?? "null"})${tail ? `: ${tail}` : ""}`));
      };
      const onAbort = () => finish(new Error("CDP browser launch aborted."));
      signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        finish(new Error(`Timed out waiting for Chromium DevTools endpoint (${timeoutMs}ms).`));
      }, timeoutMs);
      timer.unref?.();
      child.once("error", onError);
      child.once("exit", onExit);
      child.stderr?.on("data", onStderr);
    });
    const ws = await connectWebSocket(wsUrl, Math.min(1e4, timeoutMs), signal);
    const browser = new CdpBrowser({
      ws,
      child,
      userDataDir,
      isHeadlessShell: discovered.isHeadlessShell,
      executablePath: discovered.executablePath,
      signal
    });
    await browser.send("Target.setDiscoverTargets", { discover: true }).catch(() => {});
    return browser;
  } catch (err) {
    cleanupFailedLaunch();
    throw err;
  }
}

// @disposabl/kit/canvas/navigation.mjs
async function navigateViaCanvasBridge(opts) {
  const routeJson = JSON.stringify(opts.route);
  const forceJson = JSON.stringify(Boolean(opts.force));
  const navKey = `__disposablCanvasNav_${Buffer.from(crypto.getRandomValues(new Uint8Array(8))).toString("hex")}`;
  const navKeyJson = JSON.stringify(navKey);
  const normHelper = `const norm = (s) => { if (typeof s !== "string") return ""; const h = s.indexOf("#"); const w = h >= 0 ? s.slice(0, h) : s; const q = w.indexOf("?"); const p = (q >= 0 ? w.slice(0, q) : w).replace(/\\/+/g, "/").replace(/\\/+$/, "") || "/"; const bp = p === "/index" ? "/" : p; const rawQ = q >= 0 ? w.slice(q + 1) : ""; if (!rawQ) return bp; const pairs = []; for (const part of rawQ.split("&")) { if (!part) continue; const eq = part.indexOf("="); const rk = eq >= 0 ? part.slice(0, eq) : part; const rv = eq >= 0 ? part.slice(eq + 1) : ""; try { const dk = decodeURIComponent(rk.replace(/\\+/g, " ")); const dv = decodeURIComponent(rv.replace(/\\+/g, " ")); pairs.push([dk, dv, encodeURIComponent(dk) + "=" + encodeURIComponent(dv)]); } catch { pairs.push([rk, rv, rk + "=" + rv]); } } pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)); const qs = pairs.map((x) => x[2]).join("&"); return qs ? bp + "?" + qs : bp; };`;
  const expr = `(() => { const b = globalThis.__disposablCanvasBridge; if (!b || typeof b.navigate !== "function") return { supported: false }; const get = typeof b.currentRoute === "function" ? () => b.currentRoute() : typeof b.getRoute === "function" ? () => b.getRoute() : null; const cur = get ? get() : undefined; const target = ${routeJson}; ${normHelper} const match = (v) => norm(v) === norm(target); if (!${forceJson} && cur !== undefined && match(cur)) return { supported: true, skipped: true, done: true, ok: true, explicitOk: true, matched: true, hasGetter: true }; const toOk = (res) => res === undefined ? true : Boolean(res && typeof res === "object" ? res.ok !== false : res); try { const res = b.navigate(target); if (res && typeof res.then === "function") { const k = ${navKeyJson}; globalThis[k] = { done: false, ok: false }; Promise.resolve(res).then((v) => { const ok = toOk(v); const explicitOk = v !== undefined && ok; globalThis[k] = { done: true, ok, explicitOk, matched: explicitOk || Boolean(get && match(get())) }; }, () => { globalThis[k] = { done: true, ok: false, explicitOk: false, matched: false }; }); return { supported: true, skipped: false, pending: true, hasGetter: Boolean(get) }; } const ok = toOk(res); const explicitOk = res !== undefined && ok; return { supported: true, skipped: false, done: true, ok, explicitOk, matched: explicitOk || Boolean(get && match(get())), hasGetter: Boolean(get) }; } catch { return { supported: true, skipped: false, done: true, ok: false, explicitOk: false, matched: false, hasGetter: Boolean(get) }; } })()`;
  const invoked = await opts.evalTenantJs(expr, 6000);
  if (!invoked.ok)
    return { supported: false };
  const val = invoked.value;
  if (!val || typeof val !== "object" || val.supported !== true) {
    return { supported: false };
  }
  if (val.skipped) {
    return { supported: true, skipped: true };
  }
  const pollIntervalMs = opts.pollIntervalMs ?? 200;
  const maxPolls = opts.maxPolls ?? 20;
  if (val.pending) {
    const pollNavExpr = `(() => { const k = ${navKeyJson}; const r = globalThis[k]; if (!r || !r.done) return { done: false }; delete globalThis[k]; return r; })()`;
    const cleanupNavKey = () => opts.evalTenantJs(`(delete globalThis[${navKeyJson}], true)`, 2000).catch(() => {});
    let resolved = null;
    for (let attempt = 0;attempt < maxPolls; attempt++) {
      const polled = await opts.evalTenantJs(pollNavExpr, 4000);
      if (!polled.ok) {
        await cleanupNavKey();
        return { supported: false };
      }
      const res = polled.value;
      if (res && typeof res === "object" && res.done) {
        resolved = res;
        break;
      }
      if (attempt + 1 < maxPolls)
        await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
    if (!resolved) {
      await cleanupNavKey();
      return { supported: false };
    }
    if (!resolved.ok)
      return { supported: false };
    if (!val.hasGetter || resolved.matched || resolved.explicitOk) {
      return { supported: true, skipped: false };
    }
  } else if (val.ok === false) {
    return { supported: false };
  } else if (val.done && val.ok && (val.hasGetter ? val.matched : val.explicitOk)) {
    return { supported: true, skipped: false };
  }
  if (val.hasGetter) {
    const checkExpr = `(() => { const b = globalThis.__disposablCanvasBridge; const v = typeof b?.currentRoute === "function" ? b.currentRoute() : typeof b?.getRoute === "function" ? b.getRoute() : undefined; const target = ${routeJson}; ${normHelper} return norm(v) === norm(target); })()`;
    for (let attempt = 0;attempt < maxPolls; attempt++) {
      const checked = await opts.evalTenantJs(checkExpr, 4000);
      if (checked.ok && checked.value === true) {
        return { supported: true, skipped: false };
      }
      if (attempt + 1 < maxPolls)
        await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
    return { supported: false };
  }
  await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  return { supported: true, skipped: false };
}

// scripts/canvas/daemon.ts
import { spawn as spawnChildProcess } from "child_process";
import {
  existsSync as existsSync2,
  mkdirSync,
  readdirSync as readdirSync2,
  readFileSync,
  rmSync as rmSync2,
  statSync,
  writeFileSync
} from "fs";
import net from "net";
import os2 from "os";
import path from "path";
var SLOTS = [
  ["ios-17-pro", "iPhone 17 Pro", "ios", "iphone-17-pro", "402\xD7874", 402, 874],
  ["and-pixel-10", "Pixel 10", "android", "pixel-10", "360\xD7808", 360, 808],
  [
    "ios-duo-closed",
    "iPhone Duo (Closed)",
    "duo",
    "iphone-duo",
    "466\xD7678 \xB7 closed",
    466,
    678,
    "closed"
  ],
  ["ios-duo-book", "iPhone Duo (Book)", "duo", "iphone-duo", "951\xD7669 \xB7 book", 951, 669, "book"]
].map(([id, name, platform, device, spec, ptW, ptH, posture]) => ({
  id,
  name,
  platform,
  device,
  spec,
  ptW,
  ptH,
  ...posture ? { posture, foldable: true } : {}
}));
var SLOT_IDS = new Set(SLOTS.map((s) => s.id));
var POSTURES = new Set(["closed", "book", "open", "laptop", "tent"]);
var SIM_VERBS = new Set([
  "describe",
  "do",
  "find",
  "assert",
  "get",
  "device",
  "settings",
  "permissions",
  "location",
  "push",
  "state",
  "defaults",
  "reset",
  "camera",
  "perf",
  "shell",
  "mode",
  "wait",
  "storage",
  "test"
]);
var MUTATING_VERBS = new Set([
  "do",
  "device",
  "settings",
  "permissions",
  "location",
  "push",
  "defaults",
  "reset",
  "camera",
  "shell",
  "mode",
  "storage"
]);
var FORBIDDEN_FLAGS = new Set(["--sim", "--port", "--bridge-port"]);
var SERVER_VALUE_FLAGS = new Set([
  "--port",
  "--bridge-port",
  "--max-active",
  "--host",
  "--app-port",
  "--app-name",
  "--resolution",
  "--project-root"
]);
var SERVER_FLAGS = new Set([...SERVER_VALUE_FLAGS, "--no-open", "--open"]);
function resolveSlotSelection(items, sel) {
  if (sel == null || sel === "all")
    return [...items];
  const parts = (Array.isArray(sel) ? sel : [sel]).flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);
  if (!parts.length)
    return [];
  const byId = new Map(items.map((i) => [i.id, i])), out = [], seen = new Set;
  const add = (i) => {
    if (!seen.has(i.id)) {
      seen.add(i.id);
      out.push(i);
    }
  };
  for (const tok of parts) {
    if (tok === "all")
      items.forEach(add);
    else if (tok === "ios" || tok === "android" || tok === "duo")
      items.forEach((i) => {
        if (i.platform === tok)
          add(i);
      });
    else {
      const m = byId.get(tok);
      if (m)
        add(m);
    }
  }
  return out;
}
function poolConcurrency(maxActive, totalSlots, targetCount) {
  if (targetCount <= 0)
    return 0;
  const cap = maxActive >= totalSlots ? 4 : Math.max(1, Math.min(2, maxActive - 1));
  return Math.min(cap, targetCount);
}
function selectEvictionVictims(slots, targetId, maxActive) {
  const live = [...slots].filter((s) => Boolean(s.context) && s.slot.id !== targetId);
  const excess = live.length - (maxActive - 1);
  if (excess <= 0)
    return [];
  return live.filter((s) => s.status !== "booting").sort((a, b) => Number(Boolean(a.appTarget)) - Number(Boolean(b.appTarget)) || a.lastUsedAt - b.lastUsedAt).slice(0, excess);
}
var MAX_LIVE_SIMS = 2;
function laneIdForSlot(slot) {
  return slot.platform === "android" ? "android-lane" : "ios-lane";
}
function viewportForSlot(slot, posture) {
  if (slot.foldable) {
    if (!posture || posture === "closed")
      return { width: 466, height: 678 };
    if (posture === "laptop")
      return { width: 669, height: 951 };
    return { width: 951, height: 669 };
  }
  return { width: slot.ptW ?? 402, height: slot.ptH ?? 874 };
}
function resolveLocalDevPort(target) {
  if (!target)
    return null;
  if (/^\d+$/.test(target)) {
    const p = Number(target);
    return Number.isInteger(p) && p >= 3000 && p <= 9999 ? p : null;
  }
  try {
    const u = new URL(target);
    if (u.protocol !== "http:" && u.protocol !== "https:")
      return null;
    if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost" && u.hostname !== "[::1]" && u.hostname !== "::1")
      return null;
    const p = Number(u.port);
    return Number.isInteger(p) && p >= 3000 && p <= 9999 ? p : null;
  } catch {
    return null;
  }
}
function resolveNativeHostLocalDevPort(target) {
  if (!target)
    return null;
  if (/^\d+$/.test(target))
    return resolveLocalDevPort(target);
  const port = resolveLocalDevPort(target);
  if (port === null)
    return null;
  try {
    const u = new URL(target);
    if (u.pathname && u.pathname !== "/" || u.search || u.hash)
      return null;
    return port;
  } catch {
    return null;
  }
}
function buildTargetUrl(meta, slot, posture, target, resolution = "medium") {
  const baseOrigin = `http://${Buffer.from(meta.activeRuntime).toString("hex")}.runtime.localhost:${meta.bridgePort}`;
  const bundlePlatform = slot.platform === "android" ? "android" : "ios";
  const qs = new URLSearchParams({
    device: slot.device,
    renderResolution: resolution,
    orientation: posture && posture !== "closed" && posture !== "laptop" ? "landscape" : "portrait",
    landscapeSide: "left",
    frameless: "1",
    showFrame: "0",
    showMenuBar: "0",
    showRail: "0",
    transparentStage: "1"
  });
  if (posture) {
    qs.set("posture", posture);
    qs.set("rest", posture);
  }
  if (meta.fetchProxyPort)
    qs.set("fetchProxyOrigin", `https://127.0.0.1:${meta.fetchProxyPort}`);
  if (!target)
    return `${baseOrigin}/?${qs}`;
  if (/^\d+$/.test(target)) {
    qs.set("bundle", `http://127.0.0.1:${target}/native.bundle?host=peach&hot=false&platform=${bundlePlatform}`);
    return `${baseOrigin}/rn/${target}?${qs}`;
  }
  const u = new URL(target);
  qs.set("bundle", u.pathname && u.pathname !== "/" ? target : `${target.replace(/\/+$/, "")}/native.bundle?host=peach&hot=false&platform=${bundlePlatform}`);
  return `${baseOrigin}${u.port ? `/rn/${u.port}` : "/rn"}?${qs}`;
}
var PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
function isPngBuffer(buf, minBytes = 1000) {
  return Boolean(buf && buf.byteLength >= minBytes && buf.subarray(0, 8).equals(PNG_MAGIC));
}
function readPngDimensions(buf) {
  if (!isPngBuffer(buf, 24))
    return null;
  if (buf.subarray(12, 16).toString("ascii") !== "IHDR")
    return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (!(width > 0 && height > 0))
    return null;
  return { width, height };
}
function isFrameAspectRatioMatch(png, slot, tolerancePt = 6) {
  const dims = readPngDimensions(png);
  if (!dims)
    return true;
  if (!(slot.ptW > 0 && slot.ptH > 0))
    return true;
  const expectedHeight = dims.height * slot.ptW / dims.width;
  return Math.abs(expectedHeight - slot.ptH) <= tolerancePt;
}
function scanBalancedJsonAt(raw, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start;i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0)
        return raw.slice(start, i + 1);
    }
  }
  return null;
}
function extractJsonCandidate(rawStdout, isPreferred, isFallback) {
  if (typeof rawStdout !== "string")
    return null;
  const trimmed = rawStdout.trim();
  if (!trimmed)
    return null;
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const direct = JSON.parse(trimmed);
      if (direct && typeof direct === "object" && !Array.isArray(direct)) {
        return direct;
      }
    } catch {}
  }
  let fallback = null;
  const tryStart = (start) => {
    const slice = rawStdout.slice(start).trim();
    if (slice.startsWith("{") && slice.endsWith("}")) {
      try {
        const direct = JSON.parse(slice);
        if (direct && typeof direct === "object" && !Array.isArray(direct)) {
          const obj = direct;
          if (isPreferred(obj))
            return obj;
          if (!fallback && (!isFallback || isFallback(obj)))
            fallback = obj;
          return null;
        }
      } catch {}
    }
    const snippet = scanBalancedJsonAt(rawStdout, start);
    if (!snippet)
      return null;
    try {
      const parsed = JSON.parse(snippet);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const obj = parsed;
        if (isPreferred(obj))
          return obj;
        if (!fallback && (!isFallback || isFallback(obj)))
          fallback = obj;
      }
    } catch {}
    return null;
  };
  const triedStarts = new Set;
  for (let i = 0;i < rawStdout.length; i++) {
    if (rawStdout[i] === "{" && (i === 0 || rawStdout[i - 1] === `
` || rawStdout[i - 1] === "\r")) {
      triedStarts.add(i);
      const hit = tryStart(i);
      if (hit)
        return hit;
    }
  }
  let idx = rawStdout.indexOf("{");
  while (idx >= 0) {
    if (!triedStarts.has(idx)) {
      const hit = tryStart(idx);
      if (hit)
        return hit;
    }
    idx = rawStdout.indexOf("{", idx + 1);
  }
  return fallback;
}
function parsePeachStateJson(rawStdout) {
  const chosen = extractJsonCandidate(rawStdout, (obj) => typeof obj.screenshot === "string" || typeof obj.screenshotBase64 === "string" || typeof obj.pngBase64 === "string", (obj) => "tree" in obj || "capturedAt" in obj || "recentErrors" in obj);
  if (!chosen)
    return null;
  const rawShot = typeof chosen.screenshot === "string" ? chosen.screenshot : typeof chosen.screenshotBase64 === "string" ? chosen.screenshotBase64 : typeof chosen.pngBase64 === "string" ? chosen.pngBase64 : "";
  if (!rawShot)
    return null;
  const b64 = rawShot.replace(/^data:image\/png;base64,/i, "").trim();
  if (!b64)
    return null;
  const png = Buffer.from(b64, "base64");
  if (!isPngBuffer(png, 1000))
    return null;
  const tree = Array.isArray(chosen.tree) ? chosen.tree : chosen.tree && typeof chosen.tree === "object" ? [chosen.tree] : [];
  const recentErrors = Array.isArray(chosen.recentErrors) ? chosen.recentErrors : [];
  return {
    png,
    tree,
    route: chosen.route ?? null,
    recentErrors,
    keyboard: chosen.keyboard && typeof chosen.keyboard === "object" ? chosen.keyboard : null
  };
}
function formatPeachStateErrors(recentErrors) {
  if (!Array.isArray(recentErrors) || recentErrors.length === 0)
    return "no errors captured";
  const blocks = [];
  for (const item of recentErrors) {
    if (typeof item === "string") {
      const s = item.trim();
      if (s)
        blocks.push(s);
    } else if (item && typeof item === "object") {
      const obj = item;
      const msg = typeof obj.message === "string" ? obj.message.trim() : typeof obj.error === "string" ? obj.error.trim() : typeof obj.text === "string" ? obj.text.trim() : JSON.stringify(obj);
      const stack = typeof obj.stack === "string" ? obj.stack.trim() : "";
      const combined = stack && !msg.includes(stack) ? `${msg}
${stack}` : msg;
      if (combined)
        blocks.push(combined);
    }
  }
  if (blocks.length === 0)
    return "no errors captured";
  return filterBenignRuntimeErrors(`${blocks.length} error(s):

${blocks.join(`

`)}`);
}
var GENERIC_CONTAINER_TAGS = new Set(["view", "scroll", "scrollview", "container", "group"]);
function peachTreeToCanvasNodes(tree, opts) {
  const roots = Array.isArray(tree) ? tree : tree && typeof tree === "object" ? [tree] : [];
  if (roots.length === 0)
    return [];
  const vpW = typeof opts?.width === "number" && opts.width > 0 ? opts.width : 0;
  const vpH = typeof opts?.height === "number" && opts.height > 0 ? opts.height : 0;
  const maxNodes = Math.max(1, Math.min(400, Math.trunc(opts?.maxNodes ?? 400)));
  const out = [];
  const seen = new Set;
  const stack = [];
  for (let i = roots.length - 1;i >= 0; i--) {
    stack.push({ node: roots[i], depth: 0 });
  }
  const cleanStr = (v) => typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  while (stack.length > 0 && out.length < maxNodes) {
    const item = stack.pop();
    if (item.depth > 64 || !item.node || typeof item.node !== "object")
      continue;
    const node = item.node;
    if (node.visible === false || node.hidden === true || node.opacity === 0)
      continue;
    const testID = cleanStr(node.testID ?? node.testId);
    if (testID.startsWith("sootsim-system-"))
      continue;
    if (Array.isArray(node.children)) {
      for (let i = node.children.length - 1;i >= 0; i--) {
        stack.push({ node: node.children[i], depth: item.depth + 1 });
      }
    }
    const rawGeom = node.geometry ?? node.bounds ?? node.frame ?? node.rect;
    if (!rawGeom || typeof rawGeom !== "object")
      continue;
    const rawX = Number(rawGeom.x);
    const rawY = Number(rawGeom.y);
    const rawW = Number(rawGeom.width ?? rawGeom.w);
    const rawH = Number(rawGeom.height ?? rawGeom.h);
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY) || !Number.isFinite(rawW) || !Number.isFinite(rawH) || rawW <= 0 || rawH <= 0) {
      continue;
    }
    let x0 = rawX;
    let y0 = rawY;
    let x1 = rawX + rawW;
    let y1 = rawY + rawH;
    if (vpW > 0) {
      if (x1 <= 0 || x0 >= vpW)
        continue;
      x0 = Math.max(0, Math.min(vpW, x0));
      x1 = Math.max(0, Math.min(vpW, x1));
    }
    if (vpH > 0) {
      if (y1 <= 0 || y0 >= vpH)
        continue;
      y0 = Math.max(0, Math.min(vpH, y0));
      y1 = Math.max(0, Math.min(vpH, y1));
    }
    const x = Math.round(x0);
    const y = Math.round(y0);
    const w = Math.round(x1 - x0);
    const h = Math.round(y1 - y0);
    if (w < 6 || h < 6)
      continue;
    const role = cleanStr(node.role).toLowerCase();
    const rawType = cleanStr(node.type).toLowerCase();
    const tag = role || rawType || "view";
    const labelText = (cleanStr(node.label) || cleanStr(node.accessibilityLabel) || cleanStr(node.text) || cleanStr(node.placeholder) || cleanStr(node.value) || testID).slice(0, 80);
    const isInteractive = Boolean(node.pressable || node.interactive || node.clickable);
    if (GENERIC_CONTAINER_TAGS.has(tag) && !testID && !labelText && !role && !isInteractive) {
      continue;
    }
    const key = `${x}:${y}:${w}:${h}`;
    if (seen.has(key))
      continue;
    seen.add(key);
    const selector = testID ? `[data-testid="${testID}"]` : role ? `${tag}[role="${role}"]` : typeof node.nodeId === "number" ? `${tag}[data-node-id="${node.nodeId}"]` : tag;
    out.push({
      tag,
      selector,
      label: labelText || null,
      source: null,
      rect: { x, y, w, h }
    });
  }
  return out;
}
function formatCaptureFileEntry(opts) {
  const vp = viewportForSlot(opts.slot, opts.posture ?? opts.slot.posture);
  return {
    id: opts.slot.id,
    name: opts.slot.name,
    path: opts.outPath,
    bytes: opts.bytes.byteLength,
    ptW: vp.width,
    ptH: vp.height,
    ...opts.includeData ? { dataBase64: opts.bytes.toString("base64") } : {},
    ...opts.nodes ? { nodes: opts.nodes } : {},
    ...opts.errors !== undefined ? { errors: opts.errors } : {}
  };
}
async function captureSlotWithPeachState(opts) {
  const doSleep = opts.sleep ?? ((ms) => Bun.sleep(ms));
  const retryDelayMs = opts.retryDelayMs ?? 350;
  let bestTinyValid = null;
  const rememberTinyValid = (candidate) => {
    if (!bestTinyValid || candidate.png.byteLength > bestTinyValid.png.byteLength) {
      bestTinyValid = candidate;
    }
  };
  const isHealthyFrame = (png) => !isSuspiciouslyTinyFrame(png.byteLength, opts.slot) && isFrameAspectRatioMatch(png, opts.slot);
  if (opts.simId && opts.runPeachState) {
    for (let attempt = 0;attempt < 2; attempt++) {
      try {
        const stateRes = await opts.runPeachState();
        if (stateRes.ok) {
          const parsed = parsePeachStateJson(stateRes.stdout);
          if (parsed) {
            const aspectOk = isFrameAspectRatioMatch(parsed.png, opts.slot);
            const bundle = {
              png: parsed.png,
              nodes: peachTreeToCanvasNodes(parsed.tree, {
                width: opts.slot.ptW,
                height: opts.slot.ptH
              }),
              errors: formatPeachStateErrors(parsed.recentErrors),
              route: parsed.route,
              source: "peach-state"
            };
            if (aspectOk && !isSuspiciouslyTinyFrame(parsed.png.byteLength, opts.slot)) {
              return bundle;
            }
            if (aspectOk)
              rememberTinyValid(bundle);
            if (attempt === 0) {
              await doSleep(retryDelayMs);
              continue;
            }
          }
        }
      } catch {}
      break;
    }
  }
  if (opts.simId && opts.captureNoShellScreenshot) {
    try {
      const shot = await opts.captureNoShellScreenshot();
      if (isPngBuffer(shot, 1000)) {
        const aspectOk = isFrameAspectRatioMatch(shot, opts.slot);
        if (aspectOk && !isSuspiciouslyTinyFrame(shot.byteLength, opts.slot)) {
          const errors = opts.includeErrors && opts.getErrors ? await opts.getErrors() : undefined;
          return {
            png: shot,
            nodes: [],
            ...errors !== undefined ? { errors } : {},
            source: "peach-screenshot"
          };
        }
        if (aspectOk) {
          const errors = opts.includeErrors && opts.getErrors ? await opts.getErrors() : undefined;
          rememberTinyValid({
            png: shot,
            nodes: [],
            ...errors !== undefined ? { errors } : {},
            source: "peach-screenshot"
          });
        }
      }
    } catch {}
  }
  if (opts.captureCdpFallback) {
    try {
      const cdpShot = await opts.captureCdpFallback();
      if (cdpShot && cdpShot.byteLength >= 1000 && isHealthyFrame(cdpShot)) {
        const errors = opts.includeErrors && opts.getErrors ? await opts.getErrors() : undefined;
        return {
          png: cdpShot,
          nodes: [],
          ...errors !== undefined ? { errors } : {},
          source: "cdp"
        };
      }
      if (cdpShot && cdpShot.byteLength >= 1000 && isFrameAspectRatioMatch(cdpShot, opts.slot)) {
        const errors = opts.includeErrors && opts.getErrors ? await opts.getErrors() : undefined;
        rememberTinyValid({
          png: cdpShot,
          nodes: [],
          ...errors !== undefined ? { errors } : {},
          source: "cdp"
        });
      }
    } catch {}
  }
  return bestTinyValid;
}
function planLaneActivation(opts) {
  const { lane, slot, target, forceReload, explicitLoad } = opts;
  const wantPosture = slot.foldable ? opts.wantPosture ?? slot.posture ?? "closed" : undefined;
  const wantViewport = viewportForSlot(slot, wantPosture);
  if (!lane.live || !lane.simId || forceReload || lane.appTarget !== target) {
    return {
      mode: "cold-boot",
      needsDeviceSet: false,
      needsPostureSet: Boolean(slot.foldable && wantPosture && wantPosture !== "closed"),
      needsSessionReset: false,
      needsRouteReset: false,
      wantDevice: slot.device,
      wantPosture,
      wantViewport
    };
  }
  const needsDeviceSet = lane.activeDevice !== slot.device;
  const postureAfterDevice = needsDeviceSet ? slot.foldable ? "closed" : null : lane.activePosture;
  const needsPostureSet = Boolean(slot.foldable && wantPosture && postureAfterDevice !== wantPosture);
  if (explicitLoad && !needsDeviceSet && !needsPostureSet && lane.activeSlotId === slot.id) {
    return {
      mode: "cold-boot",
      needsDeviceSet: false,
      needsPostureSet: Boolean(slot.foldable && wantPosture && wantPosture !== "closed"),
      needsSessionReset: false,
      needsRouteReset: false,
      wantDevice: slot.device,
      wantPosture,
      wantViewport
    };
  }
  const mode = !needsDeviceSet && !needsPostureSet && lane.activeSlotId === slot.id ? "noop" : "in-place";
  const crossSlotExplicitLoad = Boolean(explicitLoad && target && mode === "in-place");
  return {
    mode,
    needsDeviceSet,
    needsPostureSet,
    needsSessionReset: crossSlotExplicitLoad,
    needsRouteReset: crossSlotExplicitLoad,
    wantDevice: slot.device,
    wantPosture,
    wantViewport
  };
}
async function resetSharedLaneOnExplicitLoad(opts) {
  let sessionCleared = false;
  let sessionId = opts.priorSessionId;
  if (opts.needsSessionReset && opts.priorSessionId !== "signed-out") {
    const res = await opts.clearSession().catch(() => ({ ok: false, supported: false }));
    if (!res.ok) {
      return { ok: false, fallbackToColdBoot: true, reason: "session-clear-failed" };
    }
    if (!res.supported && opts.priorSessionId === "signed-in") {
      return { ok: false, fallbackToColdBoot: true, reason: "session-clear-unsupported" };
    }
    if (res.supported) {
      sessionCleared = true;
      sessionId = "signed-out";
    }
  }
  let routeReset = false;
  if (opts.needsRouteReset && (!opts.deviceReloaded || sessionCleared)) {
    const nav = await opts.navigateHome().catch(() => ({ ok: false }));
    if (!nav.ok) {
      return { ok: false, fallbackToColdBoot: true, reason: "route-reset-failed" };
    }
    routeReset = true;
  }
  return { ok: true, sessionCleared, routeReset, sessionId };
}
async function executeInPlaceLaneSwitch(opts) {
  const { plan, slot, runSim } = opts;
  const doSleep = opts.sleep ?? ((ms) => Bun.sleep(ms));
  let simId = opts.simId;
  let deviceReloaded = false;
  if (plan.needsDeviceSet) {
    const initialVp = plan.needsPostureSet ? viewportForSlot(slot, "closed") : plan.wantViewport;
    await opts.setViewportSize?.(initialVp).catch(() => {});
    const setRes = await runSim(simId, ["device", "set", plan.wantDevice], 15000);
    if (!setRes.ok)
      return { ok: false, reason: "device-set-failed" };
    const waitArgs = opts.hasTarget ? ["wait", "ready", "--max-ms", "10000"] : ["do", "wait", "5"];
    let readyRes = await runSim(simId, waitArgs, 13000);
    const nextId = opts.refreshSimId ? await opts.refreshSimId().catch(() => null) : null;
    if (nextId && nextId !== simId) {
      simId = nextId;
      if (!readyRes.ok) {
        readyRes = await runSim(simId, waitArgs, 13000);
      }
    }
    if (!readyRes.ok)
      return { ok: false, reason: "wait-ready-failed" };
    if (opts.hasTarget && opts.waitTenantMount) {
      await opts.waitTenantMount(simId, 3000).catch(() => false);
    }
    deviceReloaded = true;
  }
  if (plan.needsPostureSet && plan.wantPosture) {
    await opts.setViewportSize?.(plan.wantViewport).catch(() => {});
    const postureRes = await runSim(simId, ["device", "posture", plan.wantPosture], 8000);
    if (!postureRes.ok)
      return { ok: false, reason: "posture-set-failed" };
    await doSleep(220);
  } else if (!plan.needsDeviceSet) {
    await opts.setViewportSize?.(plan.wantViewport).catch(() => {});
  }
  return {
    ok: true,
    simId,
    deviceReloaded,
    activeDevice: plan.wantDevice,
    activePosture: slot.foldable ? plan.wantPosture ?? "closed" : null
  };
}
function detectLinuxNativeHost(opts = {}) {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const env = opts.env ?? process.env;
  if (platform !== "linux" || arch !== "x64" && arch !== "x86_64") {
    return { available: false, binaryPath: null, version: null };
  }
  if (env.DISPOSABL_PEACH_NATIVE_HOST === "0" || env.DISPOSABL_PEACH_NATIVE_HOST === "false") {
    return { available: false, binaryPath: null, version: null };
  }
  const peachHome = opts.peachHome ?? env.PEACH_HOME ?? path.join(os2.homedir(), ".peach");
  const isExecFile = (p) => {
    try {
      const st = statSync(p);
      return st.isFile() && (st.mode & 73) !== 0;
    } catch {
      return false;
    }
  };
  const pinned = env.PEACH_DESKTOP_VERSION?.trim();
  if (pinned) {
    for (const rootSub of ["desktop", "host"]) {
      const candidate = path.join(peachHome, rootSub, "versions", pinned, "bin", "peach-host");
      if (isExecFile(candidate)) {
        return { available: true, binaryPath: candidate, version: pinned };
      }
    }
  }
  for (const rootSub of ["desktop", "host"]) {
    const versionsDir = path.join(peachHome, rootSub, "versions");
    if (existsSync2(versionsDir)) {
      try {
        const dirs = readdirSync2(versionsDir).filter((d) => !d.startsWith(".")).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
        for (const ver of dirs) {
          const direct = path.join(versionsDir, ver, "bin", "peach-host");
          if (isExecFile(direct)) {
            return { available: true, binaryPath: direct, version: ver };
          }
          const verPath = path.join(versionsDir, ver);
          try {
            for (const child of readdirSync2(verPath)) {
              const nested = path.join(verPath, child, "bin", "peach-host");
              if (isExecFile(nested)) {
                return { available: true, binaryPath: nested, version: ver };
              }
            }
          } catch {}
        }
      } catch {}
    }
    for (const rel of [
      path.join(peachHome, rootSub, "current", "bin", "peach-host"),
      path.join(peachHome, rootSub, "bin", "peach-host")
    ]) {
      if (isExecFile(rel)) {
        return { available: true, binaryPath: rel, version: null };
      }
    }
  }
  return { available: false, binaryPath: null, version: null };
}
function buildNativeHostOpenArgs(opts) {
  if (opts.slot.platform === "android")
    return null;
  const vp = viewportForSlot(opts.slot, opts.posture);
  const args = [
    "open",
    String(opts.localPort),
    "--new",
    "--ephemeral",
    "--driver",
    "playwright",
    "--headless",
    "--no-describe",
    "--no-hmr",
    "--no-stream",
    "--cdp-port",
    String(opts.cdpPort),
    "--port",
    String(opts.bridgePort),
    "--device",
    opts.slot.device,
    "--render-resolution",
    opts.resolution,
    "--viewport",
    `${vp.width}x${vp.height}`
  ];
  if (opts.slot.foldable && opts.posture) {
    args.push("--posture", opts.posture);
    if (opts.posture !== "closed" && opts.posture !== "laptop") {
      args.push("--orientation", "landscape");
    }
  }
  return args;
}
function shouldUseLinuxNativeHost(opts) {
  if (!opts.nativeHostInfo.available)
    return false;
  if (opts.disabledReason)
    return false;
  if (opts.slot.platform === "android")
    return false;
  if (opts.localPort === null)
    return false;
  const env = opts.env ?? process.env;
  return env.DISPOSABL_CANVAS_NATIVE_HOST === "1" || Boolean(env.PEACH_API_KEY?.trim());
}
function killManagedChild(proc, sig = "SIGTERM") {
  if (!proc || proc.exitCode !== null || proc.signalCode)
    return;
  if (process.platform !== "win32" && typeof proc.pid === "number" && proc.pid > 0) {
    try {
      process.kill(-proc.pid, sig);
    } catch {}
  }
  try {
    proc.kill?.(sig);
  } catch {}
}
function attachChildExitCleanup(proc) {
  let detached = false;
  const syncExitHandler = () => {
    killManagedChild(proc, "SIGKILL");
  };
  const detach = () => {
    if (detached)
      return;
    detached = true;
    process.off("exit", syncExitHandler);
  };
  process.once("exit", syncExitHandler);
  return detach;
}
function pickFreeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => {
        if (port > 0)
          resolve(port);
        else
          reject(new Error("Failed to allocate free loopback port"));
      });
    });
  });
}
function wrapCdpPage(context, page) {
  return {
    title: () => page.title(),
    evaluate: (expr) => page.evaluate(expr),
    setViewportSize: (vp) => page.setViewportSize(vp),
    screenshot: (opts) => page.screenshot(opts),
    bringToFront: () => page.bringToFront(),
    newScreencastSession: async () => {
      const session = await context.newCDPSession(page);
      return {
        send: (method, params) => session.send(method, params),
        on: (event, fn) => session.on(event, fn),
        detach: () => session.detach()
      };
    }
  };
}
async function closeRemoteCdpBrowser(cdpPort, timeoutMs = 1000) {
  let browserWsUrl = null;
  try {
    const res = await fetch(`http://127.0.0.1:${cdpPort}/json/version`, {
      signal: AbortSignal.timeout(Math.min(timeoutMs, 800))
    });
    if (!res.ok)
      return false;
    const data = await res.json();
    if (typeof data?.webSocketDebuggerUrl === "string" && data.webSocketDebuggerUrl.startsWith("ws")) {
      browserWsUrl = data.webSocketDebuggerUrl;
    }
  } catch {
    return false;
  }
  if (!browserWsUrl)
    return false;
  return await new Promise((resolve) => {
    let settled = false;
    let sent = false;
    const finish = (ok, sock) => {
      if (settled)
        return;
      settled = true;
      clearTimeout(timer);
      try {
        sock?.close();
      } catch {}
      resolve(ok);
    };
    const sock = new WebSocket(browserWsUrl);
    const timer = setTimeout(() => finish(false, sock), timeoutMs);
    sock.addEventListener("open", () => {
      try {
        sock.send(JSON.stringify({ id: 1, method: "Browser.close", params: {} }));
        sent = true;
      } catch {
        finish(false, sock);
      }
    }, { once: true });
    sock.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.id === 1) {
          finish(!msg.error, sock);
        }
      } catch {}
    });
    sock.addEventListener("close", () => finish(sent), { once: true });
    sock.addEventListener("error", () => finish(false, sock), { once: true });
  });
}
async function connectRemoteCdpPage(cdpPort, deviceScaleFactor, timeoutMs = 8000, shouldAbort) {
  const deadline = Date.now() + timeoutMs;
  let targetWsUrl = null;
  while (Date.now() < deadline) {
    if (shouldAbort?.())
      return null;
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`, {
        signal: AbortSignal.timeout(1500)
      });
      if (res.ok) {
        const list = await res.json();
        const hit = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl && /runtime\.localhost/i.test(t.url ?? "")) ?? list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (hit?.webSocketDebuggerUrl) {
          targetWsUrl = hit.webSocketDebuggerUrl;
          break;
        }
      }
    } catch {}
    await Bun.sleep(150);
  }
  if (!targetWsUrl || shouldAbort?.())
    return null;
  const ws = await new Promise((resolve) => {
    let settled = false;
    const sock = new WebSocket(targetWsUrl);
    const timer = setTimeout(() => {
      if (settled)
        return;
      settled = true;
      try {
        sock.close();
      } catch {}
      resolve(null);
    }, Math.max(1000, deadline - Date.now()));
    sock.addEventListener("open", () => {
      if (settled)
        return;
      settled = true;
      clearTimeout(timer);
      resolve(sock);
    }, { once: true });
    sock.addEventListener("error", () => {
      if (settled)
        return;
      settled = true;
      clearTimeout(timer);
      resolve(null);
    }, { once: true });
  });
  if (!ws)
    return null;
  let nextId = 0;
  let connected = true;
  const pending = new Map;
  const eventListeners = new Map;
  const disconnectHandlers = new Set;
  const onClose = () => {
    if (!connected)
      return;
    connected = false;
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error("Remote CDP WebSocket closed"));
      pending.delete(id);
    }
    for (const fn of [...disconnectHandlers]) {
      try {
        fn();
      } catch {}
    }
  };
  ws.addEventListener("close", onClose);
  ws.addEventListener("error", onClose);
  ws.addEventListener("message", (ev) => {
    let msg;
    try {
      const raw = typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8");
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof msg.id === "number") {
      const entry = pending.get(msg.id);
      if (!entry)
        return;
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new Error(JSON.stringify(msg.error)));
      } else {
        entry.resolve(msg.result ?? {});
      }
      return;
    }
    if (typeof msg.method === "string") {
      const set = eventListeners.get(msg.method);
      if (set) {
        const params = msg.params ?? {};
        for (const fn of [...set]) {
          try {
            fn(params);
          } catch {}
        }
      }
    }
  });
  const send = (method, params = {}, callTimeoutMs = 15000) => {
    if (!connected || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`Remote CDP not connected (${method})`));
    }
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (pending.delete(id))
          reject(new Error(`Remote CDP ${method} timed out`));
      }, callTimeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };
  await send("Page.enable", {}, 5000).catch(() => {});
  await send("Runtime.enable", {}, 5000).catch(() => {});
  const page = {
    async title() {
      const res = await send("Runtime.evaluate", {
        expression: "document.title",
        returnByValue: true
      });
      const val = res.result?.value;
      return typeof val === "string" ? val : "";
    },
    async evaluate(expr) {
      const res = await send("Runtime.evaluate", {
        expression: expr,
        returnByValue: true,
        awaitPromise: true
      });
      if (res.exceptionDetails) {
        throw new Error("Remote CDP Runtime.evaluate threw");
      }
      return res.result?.value;
    },
    async setViewportSize(vp) {
      await send("Emulation.setDeviceMetricsOverride", {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor,
        mobile: false
      });
    },
    async screenshot(opts) {
      const res = await send("Page.captureScreenshot", {
        format: opts.type,
        ...opts.type === "jpeg" && opts.quality !== undefined ? { quality: opts.quality } : {},
        ...opts.clip ? { clip: { ...opts.clip, scale: 1 } } : {}
      });
      const data = typeof res.data === "string" ? res.data : "";
      return Buffer.from(data, "base64");
    },
    async bringToFront() {
      await send("Page.bringToFront", {}, 3000).catch(() => {});
    },
    async newScreencastSession() {
      const localHandlers = [];
      return {
        send: (method, params) => send(method, params ?? {}),
        on: (event, fn) => {
          let set = eventListeners.get(event);
          if (!set) {
            set = new Set;
            eventListeners.set(event, set);
          }
          set.add(fn);
          localHandlers.push({ event, fn });
        },
        detach: async () => {
          for (const { event, fn } of localHandlers) {
            eventListeners.get(event)?.delete(fn);
          }
          localHandlers.length = 0;
        }
      };
    }
  };
  return {
    page,
    isConnected: () => connected && ws.readyState === WebSocket.OPEN,
    onDisconnected: (fn) => {
      disconnectHandlers.add(fn);
    },
    close: async (closeOpts) => {
      disconnectHandlers.clear();
      try {
        if (connected && ws.readyState === WebSocket.OPEN) {
          await send("Page.stopScreencast", {}, 600).catch(() => {});
        }
        let browserClosed = false;
        if (closeOpts?.closeBrowser !== false) {
          browserClosed = await closeRemoteCdpBrowser(cdpPort, 1000).catch(() => false);
        }
        if (connected && ws.readyState === WebSocket.OPEN) {
          if (closeOpts?.closeBrowser !== false && !browserClosed) {
            await send("Page.close", {}, 600).catch(() => {});
          }
          ws.close();
        }
      } catch {}
      onClose();
    }
  };
}
var DISPLAY_HOST_CLIP_EXPR = `(() => {
  const host = document.querySelector('#peach-display-host [data-sootsim-canvas-host="true"], [data-sootsim-canvas-host="true"]');
  if (!host) return null;
  const { x, y, width, height, right, bottom } = host.getBoundingClientRect();
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    right > innerWidth + 1 ||
    bottom > innerHeight + 1
  ) {
    return { x: 0, y: 0, width: 0, height: 0, canvasReady: false };
  }
  const clampedW = Math.min(width, innerWidth - x);
  const clampedH = Math.min(height, innerHeight - y);
  if (clampedW <= 0 || clampedH <= 0) {
    return { x: 0, y: 0, width: 0, height: 0, canvasReady: false };
  }
  const hostCanvases = host.matches('canvas')
    ? [host]
    : Array.from(host.querySelectorAll('canvas'));
  const candidateCanvases =
    hostCanvases.length > 0
      ? hostCanvases
      : Array.from(document.querySelectorAll('#peach-display-host canvas'));
  let canvasReady = true;
  if (candidateCanvases.length > 0) {
    canvasReady = candidateCanvases.some((canvas) => {
      const cr = canvas.getBoundingClientRect();
      return (
        Number.isFinite(cr.width) &&
        Number.isFinite(cr.height) &&
        canvas.width > 0 &&
        canvas.height > 0 &&
        cr.width >= clampedW * 0.85 &&
        cr.height >= clampedH * 0.85
      );
    });
  }
  return { x: x + scrollX, y: y + scrollY, width: clampedW, height: clampedH, canvasReady };
})()`;
var WAIT_TWO_RAF_EXPR = `new Promise((resolve) => {
  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    resolve(true);
  };
  const timer = setTimeout(finish, 250);
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        clearTimeout(timer);
        finish();
      });
    });
  } else {
    clearTimeout(timer);
    finish();
  }
})`;
async function probeDisplayHost(page, slot) {
  if (!(slot.ptW > 0 && slot.ptH > 0))
    return { status: "absent" };
  let rect;
  try {
    rect = await page.evaluate(DISPLAY_HOST_CLIP_EXPR);
  } catch {
    return { status: "absent" };
  }
  if (!rect || typeof rect !== "object")
    return { status: "absent" };
  const { x, y, width, height, canvasReady } = rect;
  if (canvasReady === false)
    return { status: "unready" };
  if (typeof x !== "number" || typeof y !== "number" || typeof width !== "number" || typeof height !== "number" || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height) || x < 0 || y < 0 || width <= 0 || height <= 0) {
    return { status: "unready" };
  }
  if (Math.abs(height * slot.ptW / width - slot.ptH) > 4)
    return { status: "unready" };
  return { status: "ready", clip: { x, y, width, height } };
}
async function captureDisplayClip(page, slot) {
  const probed = await probeDisplayHost(page, slot);
  return probed.status === "ready" ? probed.clip : null;
}
async function waitForDisplayReady(page, slot, timeoutMs = 4000, opts) {
  if (!(slot.ptW > 0 && slot.ptH > 0))
    return null;
  const pollIntervalMs = opts?.pollIntervalMs ?? 120;
  const minWidth = slot.ptW * 0.5;
  const deadline = Date.now() + Math.max(0, timeoutMs);
  for (;; ) {
    const clip = await captureDisplayClip(page, slot);
    if (clip && clip.width >= minWidth) {
      try {
        await page.evaluate(WAIT_TWO_RAF_EXPR);
      } catch {}
      const settled = await captureDisplayClip(page, slot);
      if (settled && settled.width >= minWidth) {
        return settled;
      }
    }
    if (Date.now() >= deadline)
      return null;
    await Bun.sleep(Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())));
  }
}
var SUSPICIOUS_TINY_FRAME_BYTES = 5000;
var LARGE_VIEWPORT_AREA_PX = 200000;
function isSuspiciouslyTinyFrame(byteLength, slot) {
  return byteLength < SUSPICIOUS_TINY_FRAME_BYTES && slot.ptW * slot.ptH >= LARGE_VIEWPORT_AREA_PX;
}
async function captureValidatedFrame(opts) {
  const { slot, page } = opts;
  const shotRaw = async (clip) => {
    if (!page)
      return null;
    try {
      const b = await page.screenshot(clip ? { type: "png", clip } : { type: "png" });
      return b.byteLength > 1000 ? b : null;
    } catch {
      return null;
    }
  };
  let bestTiny = null;
  const rememberTiny = (candidate) => {
    if (candidate && (!bestTiny || candidate.byteLength > bestTiny.byteLength)) {
      bestTiny = candidate;
    }
  };
  const initialProbe = page ? await probeDisplayHost(page, slot) : { status: "absent" };
  let clip = initialProbe.status === "ready" ? initialProbe.clip : null;
  let displayExplicitlyUnready = false;
  if (initialProbe.status === "unready" && page) {
    clip = await waitForDisplayReady(page, slot, opts.displayReadyTimeoutMs ?? 2000);
    if (!clip) {
      displayExplicitlyUnready = true;
    }
  }
  if (clip) {
    const clipped = await shotRaw(clip);
    if (clipped) {
      if (!isSuspiciouslyTinyFrame(clipped.byteLength, slot)) {
        return clipped;
      }
      rememberTiny(clipped);
      await Bun.sleep(opts.retryDelayMs ?? 350);
      const retryClip = await waitForDisplayReady(page, slot, opts.displayReadyTimeoutMs ?? 2000) ?? await captureDisplayClip(page, slot) ?? clip;
      const retried = await shotRaw(retryClip);
      if (retried) {
        if (!isSuspiciouslyTinyFrame(retried.byteLength, slot)) {
          return retried;
        }
        rememberTiny(retried);
      }
    }
  }
  if (opts.captureSimScreenshot) {
    try {
      const simShot = await opts.captureSimScreenshot();
      if (simShot && simShot.byteLength > 1000) {
        if (displayExplicitlyUnready) {
          if (!isSuspiciouslyTinyFrame(simShot.byteLength, slot)) {
            return simShot;
          }
        } else if (!bestTiny || simShot.byteLength >= bestTiny.byteLength) {
          return simShot;
        }
      }
    } catch {}
  }
  if (displayExplicitlyUnready) {
    return null;
  }
  if (bestTiny)
    return bestTiny;
  if (!clip) {
    const unclipped = await shotRaw(null);
    if (unclipped)
      return unclipped;
  }
  return null;
}
var TENANT_MOUNT_PROBE_EXPR = "Boolean(globalThis.__disposablCanvasBridge) || Boolean(globalThis.__oneNative)";
async function waitForTenantAppMount(evalTenantJs, timeoutMs = 4000, opts) {
  const pollIntervalMs = opts?.pollIntervalMs ?? 250;
  const deadline = Date.now() + Math.max(0, timeoutMs);
  for (;; ) {
    const remainingMs = Math.max(250, deadline - Date.now());
    const res = await evalTenantJs(TENANT_MOUNT_PROBE_EXPR, Math.min(2500, remainingMs)).catch(() => ({
      ok: false,
      value: false
    }));
    if (res.ok && Boolean(res.value))
      return true;
    if (Date.now() >= deadline)
      return false;
    await Bun.sleep(Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())));
  }
}
var BENIGN_RESIZE_OBSERVER_ERROR_RE = /ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)\.?/i;
var PEACH_ERROR_HEADER_RE = /^(\d+)\s+error\(s\):\s*(?:\r?\n([\s\S]*))?$/i;
function splitRuntimeErrorBlocks(body, declaredCount) {
  const trimmed = body.trim();
  if (!trimmed)
    return { blocks: [], hadBlankSeparators: false };
  const byBlank = trimmed.split(/\r?\n[ \t]*\r?\n/).map((b) => b.trim()).filter(Boolean);
  if (byBlank.length > 1 || declaredCount === 1) {
    return { blocks: byBlank, hadBlankSeparators: byBlank.length > 1 };
  }
  const blocks = [];
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.trim())
      continue;
    if (blocks.length > 0 && (/^[ \t]+/.test(line) || /^at\s+/.test(line))) {
      blocks[blocks.length - 1] += `
${line}`;
    } else {
      blocks.push(line);
    }
  }
  return { blocks, hadBlankSeparators: false };
}
function filterBenignRuntimeErrors(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed)
    return "no errors captured";
  if (!BENIGN_RESIZE_OBSERVER_ERROR_RE.test(trimmed))
    return trimmed;
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      const isBenignEntry = (entry) => {
        if (typeof entry === "string")
          return BENIGN_RESIZE_OBSERVER_ERROR_RE.test(entry);
        if (entry && typeof entry === "object") {
          const obj = entry;
          const msg = typeof obj.message === "string" ? obj.message : typeof obj.error === "string" ? obj.error : typeof obj.text === "string" ? obj.text : JSON.stringify(obj);
          return BENIGN_RESIZE_OBSERVER_ERROR_RE.test(msg);
        }
        return false;
      };
      if (Array.isArray(parsed)) {
        const kept = parsed.filter((entry) => !isBenignEntry(entry));
        return kept.length === 0 ? "no errors captured" : JSON.stringify(kept);
      }
      if (parsed && typeof parsed === "object" && Array.isArray(parsed.errors)) {
        const obj = parsed;
        const kept = obj.errors.filter((entry) => !isBenignEntry(entry));
        return kept.length === 0 ? "no errors captured" : JSON.stringify({ ...obj, errors: kept });
      }
    } catch {}
  }
  const headerMatch = PEACH_ERROR_HEADER_RE.exec(trimmed);
  const declaredCount = headerMatch ? Number(headerMatch[1]) : undefined;
  const body = headerMatch ? headerMatch[2] ?? "" : trimmed;
  const { blocks, hadBlankSeparators } = splitRuntimeErrorBlocks(body, declaredCount);
  const remaining = blocks.filter((block) => !BENIGN_RESIZE_OBSERVER_ERROR_RE.test(block));
  if (remaining.length === 0)
    return "no errors captured";
  if (headerMatch) {
    return `${remaining.length} error(s):

${remaining.join(`

`)}`;
  }
  return remaining.join(hadBlankSeparators ? `

` : `
`);
}
function buildChromiumLaunchArgs(platform, spki) {
  return [
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--hide-scrollbars",
    "--mute-audio",
    "--autoplay-policy=no-user-gesture-required",
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--auto-accept-this-tab-capture",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--js-flags=--no-concurrent-marking",
    ...platform === "linux" ? [
      "--enable-unsafe-webgpu",
      "--enable-unsafe-swiftshader",
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-features=CDPScreenshotNewSurface,Vulkan",
      "--use-vulkan=swiftshader",
      "--use-webgpu-adapter=swiftshader",
      "--disable-vulkan-surface",
      "--ignore-gpu-blocklist",
      "--disable-lcd-text",
      "--font-render-hinting=none"
    ] : [
      "--use-gl=angle",
      "--use-angle=metal",
      "--enable-gpu",
      "--enable-gpu-rasterization",
      "--ignore-gpu-blocklist",
      "--enable-unsafe-webgpu",
      "--enable-features=CDPScreenshotNewSurface"
    ],
    ...spki ? [`--ignore-certificate-errors-spki-list=${spki}`] : []
  ];
}
function parseThemeArg(args) {
  if (args[0] !== "settings")
    return null;
  let found = null;
  for (let i = 1;i < args.length; i++) {
    const a = args[i];
    if (a === "--theme") {
      const next = args[i + 1];
      found = next === "light" || next === "dark" ? next : null;
      i += 1;
    } else if (a.startsWith("--theme=")) {
      const val = a.slice("--theme=".length);
      found = val === "light" || val === "dark" ? val : null;
    }
  }
  return found;
}
function isSoleThemeSetting(args) {
  if (args[0] !== "settings")
    return false;
  if (args.length === 3 && args[1] === "--theme")
    return true;
  if (args.length === 2 && args[1].startsWith("--theme="))
    return true;
  return false;
}
function hasThemeFlag(args) {
  if (args[0] !== "settings")
    return false;
  for (let i = 1;i < args.length; i++) {
    const a = args[i];
    if (a === "--theme" || a.startsWith("--theme="))
      return true;
  }
  return false;
}
var ROUTE_INVALIDATING_VERBS = new Set([
  "do",
  "reset",
  "defaults",
  "shell",
  "storage",
  "mode"
]);
var THEME_INVALIDATING_VERBS = new Set(["reset", "defaults"]);
var SESSION_INVALIDATING_VERBS = new Set(["reset", "defaults", "storage"]);
function shouldSkipThemeSetting(args, currentTheme, force = false) {
  if (force || !isSoleThemeSetting(args))
    return false;
  const requested = parseThemeArg(args);
  return Boolean(requested && currentTheme === requested);
}
function applySimCacheUpdates(state, args) {
  const verb = args[0];
  if (verb && ROUTE_INVALIDATING_VERBS.has(verb)) {
    state.currentRoute = null;
  }
  if (verb && THEME_INVALIDATING_VERBS.has(verb)) {
    state.currentTheme = null;
  } else if (hasThemeFlag(args)) {
    state.currentTheme = parseThemeArg(args);
  }
  if (verb && SESSION_INVALIDATING_VERBS.has(verb)) {
    if ("currentSessionId" in state)
      state.currentSessionId = null;
    if ("currentSessionTag" in state)
      state.currentSessionTag = null;
  }
  if (verb === "device" && args[1] === "posture" && args[2]) {
    state.currentPosture = args[2];
  }
}
function formatMjpegChunk(jpeg) {
  const header = Buffer.from(`--canvasframe\r
Content-Type: image/jpeg\r
Content-Length: ${jpeg.byteLength}\r
\r
`);
  const footer = Buffer.from(`\r
`);
  return Buffer.concat([header, jpeg, footer]);
}
function pushMjpegChunk(clients, jpeg) {
  if (clients.size === 0)
    return { sent: 0, dropped: 0, removed: 0 };
  const chunk = formatMjpegChunk(jpeg);
  let sent = 0;
  let dropped = 0;
  let removed = 0;
  for (const ctrl of [...clients]) {
    if (ctrl.desiredSize !== null && ctrl.desiredSize <= 0) {
      dropped += 1;
      continue;
    }
    try {
      ctrl.enqueue(chunk);
      sent += 1;
    } catch {
      clients.delete(ctrl);
      removed += 1;
    }
  }
  return { sent, dropped, removed };
}

class CanvasHandoffStore {
  entries = new Map;
  defaultTtlMs;
  maxEntries;
  constructor(defaultTtlMs = 1e4, maxEntries = 64) {
    this.defaultTtlMs = defaultTtlMs;
    this.maxEntries = maxEntries;
  }
  create(payload, ttlMs = this.defaultTtlMs) {
    this.sweep();
    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey)
        break;
      this.delete(oldestKey);
    }
    const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("hex");
    const expiresAt = Date.now() + ttlMs;
    const timer = setTimeout(() => {
      this.entries.delete(nonce);
    }, ttlMs);
    timer.unref?.();
    this.entries.set(nonce, { payload, expiresAt, timer });
    return nonce;
  }
  consume(nonce) {
    if (!/^[0-9a-f]{32,128}$/i.test(nonce))
      return null;
    const entry = this.entries.get(nonce);
    if (!entry)
      return null;
    this.entries.delete(nonce);
    clearTimeout(entry.timer);
    if (Date.now() > entry.expiresAt)
      return null;
    return entry.payload;
  }
  delete(nonce) {
    const entry = this.entries.get(nonce);
    if (!entry)
      return false;
    this.entries.delete(nonce);
    clearTimeout(entry.timer);
    return true;
  }
  size() {
    this.sweep();
    return this.entries.size;
  }
  clear() {
    for (const entry of this.entries.values())
      clearTimeout(entry.timer);
    this.entries.clear();
  }
  sweep() {
    const now = Date.now();
    for (const [key, entry] of this.entries) {
      if (now > entry.expiresAt) {
        clearTimeout(entry.timer);
        this.entries.delete(key);
      }
    }
  }
}
function isLoopbackAddress(address) {
  if (!address)
    return false;
  const clean = address.trim().toLowerCase();
  return clean === "127.0.0.1" || clean === "::1" || clean === "::ffff:127.0.0.1";
}
function redactSecrets(message, secrets) {
  let out = message;
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      out = out.split(secret).join("[redacted]");
    }
  }
  return out;
}
function buildCanvasAuthStartExpr(handoffUrl, resultKey) {
  const urlJson = JSON.stringify(handoffUrl);
  const keyJson = JSON.stringify(resultKey);
  return `(() => { const b = globalThis.__disposablCanvasBridge; if (!b || (typeof b.setSession !== "function" && typeof b.clearSession !== "function" && typeof b.applyHandoff !== "function")) return { supported: false }; const k = ${keyJson}; globalThis[k] = { done: false, ok: false, error: null }; Promise.resolve().then(() => fetch(${urlJson}, { cache: "no-store" })).then((r) => { if (!r.ok) throw new Error("handoff HTTP " + r.status); return r.json(); }).then((p) => { const wantSignedOut = Boolean(p && (p.sessionId === "signed-out" || p.sessionTag === "signed-out")); const hasTokens = Boolean(p && typeof p.accessToken === "string" && p.accessToken.length > 0 && typeof p.refreshToken === "string" && p.refreshToken.length > 0); let call; if (wantSignedOut) { if (typeof b.clearSession === "function") call = b.clearSession(); else if (typeof b.setSession === "function") call = b.setSession(null); else if (typeof b.applyHandoff === "function") call = b.applyHandoff(p); else throw new Error("Canvas bridge does not support signed-out handoff"); } else if (typeof b.setSession === "function") { if (!hasTokens) throw new Error("Signed-in session requires both accessToken and refreshToken"); call = b.setSession({ accessToken: p.accessToken, refreshToken: p.refreshToken }); } else if (typeof b.applyHandoff === "function") { call = b.applyHandoff(p); } else { throw new Error("Canvas bridge does not support signed-in handoff"); } return Promise.resolve(call).then((out) => ({ out, wantSignedOut })); }).then(({ out, wantSignedOut }) => { let ok = true; let error = null; if (out && typeof out === "object") { if (out.ok === false) { ok = false; error = typeof out.error === "string" ? out.error : "Auth handoff rejected"; } else if (typeof out.isAuthenticated === "boolean") { const expected = !wantSignedOut; if (out.isAuthenticated !== expected) { ok = false; error = expected ? "App bridge did not become authenticated" : "App bridge remained authenticated after sign-out"; } } } else if (out !== undefined) { ok = Boolean(out); } globalThis[k] = { done: true, ok, error }; }).catch((e) => { globalThis[k] = { done: true, ok: false, error: e instanceof Error ? e.message : String(e) }; }); return { supported: true, started: true }; })()`;
}
function buildCanvasAuthPollExpr(resultKey) {
  const keyJson = JSON.stringify(resultKey);
  return `(() => { const k = ${keyJson}; const r = globalThis[k]; if (!r || !r.done) return { done: false }; delete globalThis[k]; return r; })()`;
}
async function applyCanvasAuthHandoff(opts) {
  const { state, requestedSessionTag } = opts;
  const effectiveSessionId = opts.requestedSessionId ?? (requestedSessionTag === "signed-out" ? "signed-out" : "signed-in");
  const currentSessionId = state.currentSessionId !== undefined ? state.currentSessionId : state.currentSessionTag === null ? null : state.currentSessionTag === "signed-out" ? "signed-out" : "signed-in";
  if (!opts.force && state.currentSessionTag === requestedSessionTag && currentSessionId === effectiveSessionId) {
    return {
      ok: true,
      id: state.slotId,
      simId: state.simId,
      sessionId: currentSessionId,
      sessionTag: state.currentSessionTag,
      supported: true,
      applied: false,
      skipped: true
    };
  }
  const payload = effectiveSessionId === "signed-out" ? { sessionId: "signed-out", sessionTag: "signed-out" } : {
    sessionId: "signed-in",
    sessionTag: requestedSessionTag,
    ...opts.accessToken ? { accessToken: opts.accessToken } : {},
    ...opts.refreshToken ? { refreshToken: opts.refreshToken } : {}
  };
  const nonce = opts.handoffStore.create(payload);
  const handoffUrl = `http://127.0.0.1:${opts.canvasPort}/__canvas_handoff/${nonce}`;
  const resultKey = `__disposablCanvasHandoff_${nonce.slice(0, 16)}`;
  const secrets = [opts.accessToken, opts.refreshToken];
  try {
    const start = await opts.evalTenantJs(buildCanvasAuthStartExpr(handoffUrl, resultKey), 8000);
    if (!start.ok) {
      return {
        ok: false,
        id: state.slotId,
        simId: state.simId,
        sessionId: currentSessionId,
        sessionTag: state.currentSessionTag,
        supported: false,
        applied: false,
        error: redactSecrets(start.error || "Failed to evaluate auth handoff", secrets)
      };
    }
    const startVal = start.value;
    if (!startVal || typeof startVal !== "object" || startVal.supported === false) {
      return {
        ok: true,
        id: state.slotId,
        simId: state.simId,
        sessionId: currentSessionId,
        sessionTag: state.currentSessionTag,
        supported: false,
        applied: false
      };
    }
    const pollExpr = buildCanvasAuthPollExpr(resultKey);
    const cleanupResultKey = () => opts.evalTenantJs(`(delete globalThis[${JSON.stringify(resultKey)}], true)`, 2000).catch(() => {});
    const maxPolls = opts.maxPolls ?? 60;
    const pollIntervalMs = opts.pollIntervalMs ?? 100;
    for (let attempt = 0;attempt < maxPolls; attempt++) {
      const polled = await opts.evalTenantJs(pollExpr, 5000);
      if (!polled.ok) {
        if ("currentSessionId" in state)
          state.currentSessionId = null;
        state.currentSessionTag = null;
        state.currentRoute = null;
        await cleanupResultKey();
        return {
          ok: false,
          id: state.slotId,
          simId: state.simId,
          sessionId: null,
          sessionTag: state.currentSessionTag,
          supported: true,
          applied: false,
          error: redactSecrets(polled.error || "Auth handoff poll failed", secrets)
        };
      }
      const res = polled.value;
      if (res && typeof res === "object" && res.done) {
        if (res.ok) {
          if ("currentSessionId" in state)
            state.currentSessionId = effectiveSessionId;
          state.currentSessionTag = requestedSessionTag;
          state.currentRoute = null;
          return {
            ok: true,
            id: state.slotId,
            simId: state.simId,
            sessionId: effectiveSessionId,
            sessionTag: state.currentSessionTag,
            supported: true,
            applied: true
          };
        }
        if ("currentSessionId" in state)
          state.currentSessionId = null;
        state.currentSessionTag = null;
        state.currentRoute = null;
        return {
          ok: false,
          id: state.slotId,
          simId: state.simId,
          sessionId: null,
          sessionTag: state.currentSessionTag,
          supported: true,
          applied: false,
          error: redactSecrets(res.error || "Auth handoff rejected by app bridge", secrets)
        };
      }
      if (attempt + 1 < maxPolls)
        await Bun.sleep(pollIntervalMs);
    }
    if ("currentSessionId" in state)
      state.currentSessionId = null;
    state.currentSessionTag = null;
    state.currentRoute = null;
    await cleanupResultKey();
    return {
      ok: false,
      id: state.slotId,
      simId: state.simId,
      sessionId: null,
      sessionTag: state.currentSessionTag,
      supported: true,
      applied: false,
      error: "Auth handoff timed out"
    };
  } finally {
    opts.handoffStore.delete(nonce);
  }
}
var HEADLESS_SHELL_NAME_RE2 = /^chrome-headless-shell(?:\.exe)?$/i;
var DAEMON_PATH_BROWSER_NAMES = [
  "chrome-headless-shell",
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "brave-browser",
  "microsoft-edge"
];
function resolveDaemonChromiumBinary(opts = {}) {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const shared = findChromiumBinary({
    headless: true,
    platform,
    arch: opts.arch ?? process.arch,
    env,
    homeDir: opts.homeDir ?? os2.homedir(),
    systemCandidates: opts.systemCandidates ?? null
  });
  if (shared)
    return shared;
  const isRegularFile = (p) => {
    try {
      return existsSync2(p) && statSync(p).isFile();
    } catch {
      return false;
    }
  };
  if (platform === "linux") {
    for (const snapPath of opts.snapPaths ?? ["/snap/bin/chromium"]) {
      if (isRegularFile(snapPath)) {
        return { executablePath: snapPath, isHeadlessShell: false, source: "snap" };
      }
    }
  }
  const pathDirs = String(env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    for (const name of DAEMON_PATH_BROWSER_NAMES) {
      const candidate = path.join(dir, name);
      if (isRegularFile(candidate)) {
        return {
          executablePath: candidate,
          isHeadlessShell: HEADLESS_SHELL_NAME_RE2.test(name),
          source: "path"
        };
      }
    }
  }
  return null;
}
function attachBrowserExitCleanup(browser) {
  const child = browser._child ?? null;
  const userDataDir = typeof browser._userDataDir === "string" ? browser._userDataDir : null;
  let detached = false;
  const syncExitHandler = () => {
    if (child && child.exitCode === null && typeof child.pid === "number" && child.pid > 0) {
      if (process.platform !== "win32") {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          try {
            child.kill?.("SIGKILL");
          } catch {}
        }
      } else {
        try {
          child.kill?.("SIGKILL");
        } catch {}
      }
    }
    if (userDataDir) {
      try {
        rmSync2(userDataDir, { recursive: true, force: true });
      } catch {}
    }
  };
  const detach = () => {
    if (detached)
      return;
    detached = true;
    process.off("exit", syncExitHandler);
  };
  process.once("exit", syncExitHandler);
  const originalClose = browser.close.bind(browser);
  browser.close = async () => {
    try {
      await originalClose();
    } finally {
      detach();
    }
  };
  return detach;
}
var MAX_COALESCED_DO_GROUP = 4;
var DEFAULT_SIM_STEP_TIMEOUT_MS = 25000;
var BATCHABLE_DO_ACTIONS = new Set([
  "tap",
  "double-tap",
  "tap-text",
  "tap-id",
  "type",
  "type-into",
  "key",
  "key-sequence",
  "dismiss",
  "scroll",
  "drag",
  "swipe",
  "long-press",
  "action",
  "increment",
  "decrement",
  "touch",
  "pinch"
]);
function simBatchGroupTimeoutMs(count) {
  const steps = Math.max(1, Math.min(MAX_COALESCED_DO_GROUP, Math.trunc(Number(count) || 1)));
  return steps * DEFAULT_SIM_STEP_TIMEOUT_MS;
}
var isChainScopedDoFlag = (arg) => /^--(?:then|json|no-wait|strict|help)$|^-h$|^--(?:timeout|frames|duration|output|testid|text)(?:=|$)/.test(arg);
function canCoalesceDoStep(args) {
  return args[0] === "do" && args.length > 1 && BATCHABLE_DO_ACTIONS.has(args[1]) && !args.some(isChainScopedDoFlag);
}
function groupSimCommands(steps) {
  const groups = [];
  for (const args of steps) {
    const coalesceable = canCoalesceDoStep(args);
    const previous = groups.at(-1);
    if (coalesceable && previous?.coalesceable && previous.count < MAX_COALESCED_DO_GROUP) {
      previous.args.push("--then", ...args.slice(1));
      previous.count++;
    } else {
      groups.push({ args: [...args], count: 1, coalesceable });
    }
  }
  return groups.map(({ args, count }) => ({
    args: count > 1 && !args.includes("--json") ? [...args, "--json"] : args,
    count
  }));
}
function parsePeachDoChainResult(rawStdout, expectedCount, exitOk) {
  const obj = extractJsonCandidate(rawStdout, (o) => "ok" in o || "success" in o || "error" in o || Array.isArray(o.steps) || Array.isArray(o.results));
  if (!obj) {
    return { ok: exitOk };
  }
  const topOk = obj.ok !== false && obj.success !== false && !obj.error;
  const rawSteps = Array.isArray(obj.steps) ? obj.steps : Array.isArray(obj.results) ? obj.results : null;
  if (!rawSteps) {
    if (!exitOk || !topOk) {
      const msg = typeof obj.error === "string" ? obj.error : typeof obj.message === "string" ? obj.message : rawStdout.trim();
      return { ok: false, errorOutput: msg };
    }
    return { ok: true };
  }
  const formatStep = (entry) => {
    if (typeof entry === "string")
      return entry;
    if (entry && typeof entry === "object") {
      const rec = entry;
      if (typeof rec.error === "string" && rec.error.trim())
        return rec.error.trim();
      if (typeof rec.output === "string" && rec.output.trim())
        return rec.output.trim();
      if (typeof rec.message === "string" && rec.message.trim())
        return rec.message.trim();
      return JSON.stringify(rec);
    }
    return String(entry ?? "");
  };
  let failedIndex = -1;
  const stepOutputs = [];
  for (let i = 0;i < rawSteps.length; i++) {
    const entry = rawSteps[i];
    stepOutputs.push(formatStep(entry));
    if (failedIndex < 0 && entry && typeof entry === "object" && (entry.ok === false || entry.success === false || Boolean(entry.error))) {
      failedIndex = i;
    }
  }
  const truncated = rawSteps.length < expectedCount;
  if (!exitOk || !topOk || failedIndex >= 0 || truncated) {
    const effectiveFail = failedIndex >= 0 ? failedIndex : Math.min(rawSteps.length, Math.max(0, expectedCount - 1));
    const errorOutput = (failedIndex >= 0 ? stepOutputs[failedIndex] : undefined) || (typeof obj.error === "string" ? obj.error : undefined) || (typeof obj.message === "string" ? obj.message : undefined) || rawStdout.trim();
    return {
      ok: false,
      stepOutputs,
      failedIndex: effectiveFail,
      errorOutput
    };
  }
  return { ok: true, stepOutputs };
}
async function runGroupedSimBatch(steps, execStep, onFailedDoChain) {
  const results = [];
  let completedSteps = 0;
  for (const { args, count } of groupSimCommands(steps)) {
    const result = await execStep(args, count);
    const { stepOutputs, failedIndex, ...publicResult } = result;
    if (result.ok) {
      if (count > 1 && Array.isArray(stepOutputs) && stepOutputs.length >= count) {
        for (let i = 0;i < count; i++) {
          results.push({ ...publicResult, output: stepOutputs[i] });
        }
      } else {
        for (let i = 0;i < count; i++)
          results.push(publicResult);
      }
      completedSteps += count;
    } else {
      results.push(count > 1 ? {
        ...publicResult,
        grouped: true,
        stepCount: count,
        startIndex: completedSteps,
        ...failedIndex !== undefined ? { failedIndex: completedSteps + failedIndex } : {}
      } : publicResult);
      if (args[0] === "do")
        onFailedDoChain?.();
      break;
    }
  }
  return results;
}
function validateSimArgs(raw) {
  if (!Array.isArray(raw) || !raw.length)
    return { ok: false, error: "Non-empty simulator args[] array is required." };
  const args = [];
  for (const item of raw) {
    if (typeof item !== "string" || !item.length || item.includes("\x00"))
      return { ok: false, error: "Simulator args must be non-empty strings without NUL bytes." };
    if (FORBIDDEN_FLAGS.has(item) || /^--(sim|port|bridge-port)=/.test(item))
      return {
        ok: false,
        error: `Flag "${item}" is managed by Disposabl Canvas and cannot be overridden.`
      };
    args.push(item);
  }
  if (args[0] === "canvas-route") {
    const route = args[1] ?? "";
    if (args.length !== 2 || route.length > 2048 || !/^\/(?!\/)/.test(route) || /[\\\x00-\x1f\x7f#]/.test(route))
      return { ok: false, error: "Expected one app-relative Canvas route." };
    return { ok: true, args };
  }
  return SIM_VERBS.has(args[0]) ? { ok: true, args } : { ok: false, error: `Unsupported simulator command "${args[0]}".` };
}
var HOME = os2.homedir();
var RUNTIME_HOME = process.env.PEACH_HOME || path.join(HOME, ".peach");
var RUNTIME_BIN = existsSync2(path.join(HOME, ".local/bin/peach")) ? path.join(HOME, ".local/bin/peach") : existsSync2("/usr/local/bin/peach") ? "/usr/local/bin/peach" : "peach";
var ENV_WITH_PATH = {
  ...process.env,
  CI: "1",
  PATH: `${path.join(HOME, ".bun/bin")}:${path.join(HOME, ".local/bin")}:/usr/local/bin:${process.env.PATH ?? ""}`
};
var getFlag = (argv, name) => {
  for (let i = 0;i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith(`${name}=`))
      return a.slice(name.length + 1) || undefined;
    if (a === name)
      return argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
  }
  return;
};
var readFirstJson = (paths) => {
  for (const file of paths)
    if (existsSync2(file))
      try {
        return { data: JSON.parse(readFileSync(file, "utf8")), file };
      } catch {}
  return null;
};
async function runRuntime(args, timeoutMs = 25000) {
  const proc = Bun.spawn([RUNTIME_BIN, ...args], {
    env: ENV_WITH_PATH,
    stdout: "pipe",
    stderr: "pipe"
  }), timer = setTimeout(() => proc.kill("SIGTERM"), timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited
    ]);
    return { ok: code === 0, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}
var HELP = `Disposabl Mobile Simulator Service \u2014 headless iOS, Android, and Foldable Duo simulator API for Disposabl Canvas
Usage:
  disposabl-canvas [serve] [--port 7670] [--app-port <port>] [--resolution low|medium|high] [--max-active <n>]
  disposabl-canvas status|load|clear|capture|record|stop [options]
  disposabl-canvas [slotId] <sim-cmd> [args...] | --slots <sel> <sim-cmd> [args...]`;
async function runLocalCli(rawArgv) {
  const first = rawArgv[0];
  if (first === "-h" || first === "--help" || first === "help") {
    console.log(HELP);
    process.exit(0);
  }
  const port = Number(getFlag(rawArgv, "--port") ?? 7670), base = `http://127.0.0.1:${port}`;
  const api = async (route, body) => {
    const res = await fetch(`${base}${route}`, body === undefined ? undefined : {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new Error(json.error || `HTTP ${res.status}`);
    return json;
  };
  try {
    if (first === "status") {
      const data = await api("/health");
      if (rawArgv.includes("--json"))
        console.log(JSON.stringify(data, null, 2));
      else {
        console.log(`Disposabl Canvas (:${port}, bridge :${data.bridgePort})`);
        for (const it of data.items)
          console.log(`  ${it.id.padEnd(18)} ${it.status.padEnd(8)} ${(it.appLabel ?? "Blank Home").padEnd(16)} ${it.simId ?? "-"}${it.posture ? ` [${it.posture}]` : ""}`);
      }
    } else if (first === "load") {
      const target = rawArgv[1];
      if (!target || target.startsWith("--"))
        throw new Error("Usage: disposabl-canvas load <port|url> [--slots ...] [--app-name <name>]");
      console.log(JSON.stringify(await api("/api/load", {
        target,
        slots: getFlag(rawArgv, "--slots") ?? "all",
        appName: getFlag(rawArgv, "--app-name")
      }), null, 2));
    } else if (first === "clear")
      console.log(JSON.stringify(await api("/api/clear", { slots: getFlag(rawArgv, "--slots") ?? "all" }), null, 2));
    else if (first === "capture") {
      const res = await api("/api/capture", {
        dir: getFlag(rawArgv, "--dir") ?? "/tmp/disposabl-canvas-shots",
        slots: getFlag(rawArgv, "--slots") ?? "all",
        fresh: rawArgv.includes("--fresh")
      });
      for (const f of res.files)
        console.log(`${f.id}	${f.path}	(${Math.round(f.bytes / 1024)} KB)`);
    } else if (first === "record") {
      const id = rawArgv[1] && !rawArgv[1].startsWith("--") ? rawArgv[1] : "ios-17-pro", duration = Math.max(2, Math.min(30, Number(getFlag(rawArgv, "--duration") ?? 5) || 5));
      const res = await api("/api/record", {
        id,
        output: getFlag(rawArgv, "--output") ?? "/tmp/disposabl-canvas.mp4",
        duration
      });
      console.log(`${res.id}	${res.path}	(${Math.round(res.bytes / 1024)} KB)`);
    } else if (first === "stop") {
      await api("/api/stop", {}).catch(() => {});
      console.log(`Stopped Disposabl Canvas on :${port}.`);
    } else {
      let id, slots, i = 0;
      for (;i < rawArgv.length; i++) {
        const a = rawArgv[i];
        const opt = /^--(port|slot|slots)(?:=(.*))?$/.exec(a);
        if (opt && (opt[2] !== undefined || rawArgv[i + 1])) {
          const val = opt[2] ?? rawArgv[++i];
          if (opt[1] === "slot")
            id = val;
          else if (opt[1] === "slots")
            slots = val;
        } else if (!id && !slots && SLOT_IDS.has(a)) {
          id = a;
        } else
          break;
      }
      const simArgs = rawArgv.slice(i);
      if (!simArgs.length)
        throw new Error(HELP);
      const res = await api("/api/sim", { ...slots ? { slots } : { id: id ?? "ios-17-pro" }, args: simArgs });
      if (res.results.length === 1) {
        const out = res.results[0].output.trim();
        if (out)
          console.log(out);
      } else
        for (const r of res.results)
          console.log(`=== ${r.id} ===
${r.output.trim() || "(no output)"}`);
      if (!res.ok)
        process.exit(1);
    }
    process.exit(0);
  } catch (err) {
    console.error(`disposabl-canvas ${first} failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
function startCanvasServer(rawArgv) {
  const args = rawArgv[0] === "serve" ? rawArgv.slice(1) : rawArgv;
  const appTarget = getFlag(args, "--app-port") ?? args.find((a, i) => /^\d+$/.test(a) && !SERVER_VALUE_FLAGS.has(args[i - 1] ?? "")) ?? null;
  const appName = getFlag(args, "--app-name") ?? null, canvasPort = Number(getFlag(args, "--port") ?? 7670), bridgePort = Number(getFlag(args, "--bridge-port") ?? 7668);
  const canvasHost = getFlag(args, "--host") ?? (process.platform === "linux" ? "0.0.0.0" : "127.0.0.1");
  const resolution = getFlag(args, "--resolution") ?? (process.platform === "linux" ? "low" : "medium");
  const rawMaxActiveFlag = getFlag(args, "--max-active");
  const maxLiveSims = Math.max(1, Math.min(MAX_LIVE_SIMS, Number(rawMaxActiveFlag ?? MAX_LIVE_SIMS) || MAX_LIVE_SIMS));
  const advertisedMaxActive = rawMaxActiveFlag !== undefined ? Math.max(1, Math.min(maxLiveSims, Number(rawMaxActiveFlag) || 1)) : 1;
  const nativeHostInfo = detectLinuxNativeHost();
  let nativeHostDisabledReason = null;
  const HOP_HEADERS = new Set([
    "host",
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "content-length",
    "content-encoding",
    "accept-encoding"
  ]);
  const lanes = new Map(["ios-lane", "android-lane"].map((id) => [
    id,
    {
      id,
      simId: null,
      activeSlotId: null,
      activeDevice: null,
      activePosture: null,
      appTarget: null,
      appLabel: null,
      currentRoute: null,
      currentTheme: null,
      currentSessionId: null,
      currentSessionTag: null,
      lastUsedAt: 0,
      cdpGen: 0,
      busy: Promise.resolve()
    }
  ]));
  const slotStates = new Map(SLOTS.map((slot) => [
    slot.id,
    {
      slot,
      simId: null,
      status: "idle",
      appTarget: null,
      appLabel: null,
      currentRoute: null,
      currentTheme: null,
      currentPosture: slot.posture ?? null,
      currentSessionId: null,
      currentSessionTag: null,
      posture: slot.posture,
      ptW: slot.ptW,
      ptH: slot.ptH,
      lastErrors: "no errors captured",
      lastUsedAt: 0,
      touched: false,
      loadGen: 0,
      streamClients: new Set,
      lastJpegAt: 0
    }
  ]));
  const laneForSlot = (st) => lanes.get(laneIdForSlot(st.slot));
  const isLaneLive = (lane) => Boolean(lane.simId && lane.page && (lane.context || lane.nativeHost?.cdp.isConnected()));
  const isSlotActiveOnLane = (st) => {
    const lane = laneForSlot(st);
    return isLaneLive(lane) && lane.activeSlotId === st.slot.id && st.simId === lane.simId && st.status === "ready";
  };
  const tunnels = new Map;
  const handoffStore = new CanvasHandoffStore(1e4);
  let sharedBrowser = null, browserLaunchPromise = null, shuttingDown = false, activeRequests = 0, lastActivityAt = 0, contextGate = Promise.resolve();
  let server = null;
  const withContextGate = (fn) => {
    const next = contextGate.then(fn, fn);
    contextGate = next.then(() => {
      return;
    }, () => {
      return;
    });
    return next;
  };
  let bridgeMeta = null;
  let singleSimBusy = Promise.resolve();
  const enqueueSlot = (id, fn) => {
    const st = slotStates.get(id);
    if (maxLiveSims <= 1) {
      const next = singleSimBusy.then(() => fn(st), () => fn(st));
      singleSimBusy = next.then(() => {
        return;
      }, () => {
        return;
      });
      return next;
    }
    const lane = laneForSlot(st);
    const next = lane.busy.then(() => fn(st), () => fn(st));
    lane.busy = next.then(() => {
      return;
    }, () => {
      return;
    });
    return next;
  };
  const runPool = async (slots, worker) => {
    const byLane = new Map;
    for (const st of slots) {
      const lid = laneIdForSlot(st.slot);
      const list = byLane.get(lid);
      if (list)
        list.push(st);
      else
        byLane.set(lid, [st]);
    }
    const groups = [...byLane.values()];
    if (maxLiveSims <= 1) {
      for (const group of groups) {
        for (const st of group)
          await worker(st);
      }
      return;
    }
    await Promise.all(groups.map(async (group) => {
      for (const st of group)
        await worker(st);
    }));
  };
  const resolveSlots = (sel) => resolveSlotSelection(SLOTS, sel).map((slot) => slotStates.get(slot.id));
  const serializeSlot = (st, includeFrame = false) => ({
    id: st.slot.id,
    name: st.slot.name,
    platform: st.slot.platform,
    device: st.slot.device,
    simId: st.simId,
    status: st.status,
    appTarget: st.appTarget,
    appLabel: st.appLabel,
    currentRoute: st.currentRoute,
    currentTheme: st.currentTheme,
    currentPosture: st.currentPosture,
    currentSessionId: st.currentSessionId,
    currentSessionTag: st.currentSessionTag,
    posture: st.posture ?? null,
    ptW: st.ptW,
    ptH: st.ptH,
    error: st.error ?? null,
    ...includeFrame ? { frame: st.frameBase64 ?? null } : {}
  });
  const detachScreencast = async (session) => {
    await session.send("Page.stopScreencast").catch(() => {});
    await session.detach().catch(() => {});
  };
  const stopLaneScreencast = async (lane) => {
    lane.cdpGen += 1;
    const cdp = lane.cdpSession;
    lane.cdpSession = undefined;
    lane.cdpStartPromise = undefined;
    if (cdp)
      await detachScreencast(cdp);
  };
  const stopScreencast = async (st) => {
    const lane = laneForSlot(st);
    if (lane.activeSlotId === st.slot.id) {
      await stopLaneScreencast(lane);
    }
  };
  const closeSlotStreams = async (st) => {
    const clients = [...st.streamClients];
    st.streamClients.clear();
    for (const ctrl of clients) {
      try {
        ctrl.close();
      } catch {}
    }
    st.lastJpeg = undefined;
    st.lastJpegAt = 0;
    await stopScreencast(st);
  };
  const broadcastJpeg = (st, jpeg) => {
    st.lastJpeg = jpeg;
    st.lastJpegAt = Date.now();
    if (st.streamClients.size === 0)
      return;
    pushMjpegChunk(st.streamClients, jpeg);
    if (st.streamClients.size === 0)
      stopScreencast(st);
  };
  const ensureScreencast = async (st) => {
    const lane = laneForSlot(st);
    if (lane.activeSlotId !== st.slot.id)
      return;
    if (lane.cdpSession)
      return;
    if (lane.cdpStartPromise)
      return lane.cdpStartPromise;
    if (!isLaneLive(lane) || !lane.page || st.streamClients.size === 0)
      return;
    const myGen = ++lane.cdpGen;
    let cdp;
    const myPromise = (async () => {
      try {
        const page = lane.page;
        if (lane.cdpGen !== myGen || lane.activeSlotId !== st.slot.id || !page || st.streamClients.size === 0 || shuttingDown) {
          return;
        }
        const session = await page.newScreencastSession();
        if (lane.cdpGen !== myGen || lane.activeSlotId !== st.slot.id || st.streamClients.size === 0 || lane.page !== page || shuttingDown) {
          await detachScreencast(session);
          return;
        }
        cdp = session;
        const handler = (payload) => {
          if (lane.cdpGen !== myGen || lane.cdpSession !== session || lane.activeSlotId !== st.slot.id) {
            return;
          }
          const sessionId = payload.sessionId;
          const data = payload.data;
          if (typeof sessionId === "number") {
            session.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
          }
          if (typeof data === "string" && data.length > 0) {
            broadcastJpeg(st, Buffer.from(data, "base64"));
          }
        };
        lane.cdpSession = session;
        session.on("Page.screencastFrame", handler);
        await session.send("Page.startScreencast", {
          format: "jpeg",
          quality: 80,
          everyNthFrame: 1
        });
        if (lane.cdpGen !== myGen || lane.activeSlotId !== st.slot.id || st.streamClients.size === 0 || lane.page !== page || shuttingDown) {
          if (lane.cdpGen === myGen) {
            await stopLaneScreencast(lane);
          } else {
            await detachScreencast(session);
          }
        }
      } catch {
        if (lane.cdpGen === myGen) {
          await stopLaneScreencast(lane);
        } else if (cdp) {
          await detachScreencast(cdp);
        }
      } finally {
        if (lane.cdpGen === myGen) {
          lane.cdpStartPromise = undefined;
        }
      }
    })();
    lane.cdpStartPromise = myPromise;
    return myPromise;
  };
  const runSim = (simId, simArgs, timeoutMs = 25000) => runRuntime(["--sim", simId, "--port", String(bridgeMeta.bridgePort), ...simArgs], timeoutMs);
  const evalTenantJs = async (simId, expr, timeoutMs = 8000) => {
    const result = await runSim(simId, ["debug", "js", expr, "--tenant"], timeoutMs);
    if (!result.ok) {
      return {
        ok: false,
        error: (result.stderr || result.stdout || "Simulator JS evaluation failed").trim()
      };
    }
    try {
      const parsed = JSON.parse(result.stdout);
      if (!parsed.ok) {
        return {
          ok: false,
          error: typeof parsed.error === "string" ? parsed.error : "JS evaluation failed"
        };
      }
      return { ok: true, value: parsed.value };
    } catch {
      return { ok: false, error: "Invalid JSON from simulator JS evaluation" };
    }
  };
  const routerModuleCache = new Map;
  async function resolveRouterModuleId(port, platform, fresh = false) {
    const cacheKey = `${port}:${platform}`;
    if (!fresh) {
      const cached = routerModuleCache.get(cacheKey);
      if (cached)
        return cached;
    }
    const res = await fetch(`http://127.0.0.1:${port}/native.bundle?host=peach&hot=false&platform=${platform}`, { redirect: "error", signal: AbortSignal.timeout(12000) });
    if (!res.ok)
      throw new Error(`Native bundle failed (HTTP ${res.status}).`);
    const moduleId = (await res.text()).match(/\{id:"([^"\r\n]+\/router\/routeContext\.tsx?)",format:/)?.[1];
    if (!moduleId)
      throw new Error("This bundle does not expose a One native router.");
    routerModuleCache.set(cacheKey, moduleId);
    return moduleId;
  }
  async function navigateRoute(st, route, opts) {
    const cleanRoute = route;
    if (!st.simId)
      throw new Error("Native routes require a local One dev server.");
    const lane = laneForSlot(st);
    const bridgeResult = await navigateViaCanvasBridge({
      route: cleanRoute,
      force: opts?.force,
      evalTenantJs: (expr, timeoutMs) => evalTenantJs(st.simId, expr, timeoutMs)
    });
    if (bridgeResult.supported) {
      st.currentRoute = cleanRoute;
      syncLaneFromSlot(lane, st);
      if (!bridgeResult.skipped && !opts?.noCapture) {
        await Bun.sleep(120);
        await captureSlotFrame(st);
      }
      return bridgeResult.skipped ? { skipped: true } : {};
    }
    const port = resolveLocalDevPort(st.appTarget);
    if (port === null)
      throw new Error("Native routes require a local One dev server.");
    const platform = st.slot.platform === "android" ? "android" : "ios";
    const read = async (expr) => {
      const result = await runSim(st.simId, ["debug", "js", expr, "--tenant"], 6000);
      if (!result.ok)
        throw new Error("Native router unavailable.");
      const value = JSON.parse(result.stdout);
      if (!value.ok)
        throw new Error("Native route could not be opened.");
      return value.value;
    };
    const matchesRoute = (cur) => cur === cleanRoute || cleanRoute === "/" && (cur === "/" || cur === "/index");
    let moduleId = await resolveRouterModuleId(port, platform, false);
    const makeRouter = (id) => `globalThis.__oneNative.require(${JSON.stringify(id)})`;
    let router = makeRouter(moduleId);
    let currentHref;
    try {
      currentHref = await read(`${router}.routerStore.routeInfo.unstable_globalHref`);
    } catch {
      moduleId = await resolveRouterModuleId(port, platform, true);
      router = makeRouter(moduleId);
      currentHref = await read(`${router}.routerStore.routeInfo.unstable_globalHref`);
    }
    const href = `${router}.routerStore.routeInfo.unstable_globalHref`;
    if (!matchesRoute(currentHref)) {
      await read(`(${router}.router.replace(${JSON.stringify(cleanRoute)}),true)`);
      for (let attempt = 0;attempt < 24; attempt++) {
        await Bun.sleep(100);
        if (matchesRoute(await read(href))) {
          st.currentRoute = cleanRoute;
          syncLaneFromSlot(lane, st);
          if (!opts?.noCapture) {
            await Bun.sleep(120);
            await captureSlotFrame(st);
          }
          return {};
        }
      }
      throw new Error(`Native app did not open ${cleanRoute}.`);
    }
    st.currentRoute = cleanRoute;
    syncLaneFromSlot(lane, st);
    return { skipped: true };
  }
  function stopTunnel(port, optsStop) {
    const entry = tunnels.get(port);
    if (!entry || optsStop?.expectedWs && entry.ws !== optsStop.expectedWs || optsStop?.expectedTunnelId && entry.tunnelId !== optsStop.expectedTunnelId)
      return false;
    tunnels.delete(port);
    try {
      entry.proxy.stop(true);
    } catch {}
    for (const p of entry.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("Reverse tunnel disconnected"));
    }
    entry.pending.clear();
    if (optsStop?.closeReason) {
      try {
        entry.ws.send(JSON.stringify({ type: "stopped", port, reason: optsStop.closeReason }));
      } catch {}
      try {
        entry.ws.close(1000, optsStop.closeReason.slice(0, 120));
      } catch {}
    }
    return true;
  }
  function startTunnel(port, tunnelId, ws) {
    stopTunnel(port, { closeReason: `Replaced by a newer tunnel on port ${port}` });
    const pending = new Map;
    const proxy = Bun.serve({
      port,
      hostname: "127.0.0.1",
      idleTimeout: 60,
      async fetch(req) {
        if (tunnels.get(port)?.ws !== ws)
          return new Response("Reverse tunnel not connected", { status: 502 });
        const reqUrl = new URL(req.url), id = crypto.randomUUID(), headers = {};
        req.headers.forEach((v, k) => {
          if (!HOP_HEADERS.has(k.toLowerCase()))
            headers[k] = v;
        });
        const bodyBase64 = req.method !== "GET" && req.method !== "HEAD" ? Buffer.from(await req.arrayBuffer()).toString("base64") : "";
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            pending.delete(id);
            resolve(new Response("Reverse tunnel request timed out", { status: 504 }));
          }, 45000);
          pending.set(id, { resolve, reject, timer });
          try {
            ws.send(JSON.stringify({
              type: "req",
              id,
              method: req.method,
              path: reqUrl.pathname + reqUrl.search,
              headers,
              bodyBase64
            }));
          } catch {
            clearTimeout(timer);
            pending.delete(id);
            resolve(new Response("Reverse tunnel send failed", { status: 502 }));
          }
        });
      }
    });
    tunnels.set(port, { port, tunnelId, ws, proxy, pending });
    ws.send(JSON.stringify({ type: "ready", port, tunnelId }));
  }
  function readBridgeMetadata() {
    const found = readFirstJson([
      path.join(RUNTIME_HOME, "daemon.json"),
      "/run/peachd/daemon.json",
      "/var/lib/peachd/.peach/daemon.json"
    ]);
    const resolvedPort = found?.data.bridgePort ?? bridgePort, daemonDir = found ? path.dirname(found.file) : RUNTIME_HOME;
    let activeRuntime = found?.data.activeRuntime ?? "";
    if (!activeRuntime && existsSync2(path.join(RUNTIME_HOME, "runtimes")))
      activeRuntime = readdirSync2(path.join(RUNTIME_HOME, "runtimes")).filter((d) => !d.startsWith(".")).sort().at(-1) ?? "";
    if (!activeRuntime)
      throw new Error(`No installed simulator runtime found under ${RUNTIME_HOME}/runtimes.`);
    const ft = readFirstJson([
      path.join(daemonDir, "fetch-transport", `${resolvedPort}.json`),
      path.join(RUNTIME_HOME, "fetch-transport", `${resolvedPort}.json`),
      `/run/peachd/fetch-transport-${resolvedPort}.json`
    ])?.data;
    return { bridgePort: resolvedPort, activeRuntime, spki: ft?.spki, fetchProxyPort: ft?.port };
  }
  function resetSlotState(st) {
    st.currentRoute = st.currentTheme = st.currentPosture = null;
    st.currentSessionId = st.currentSessionTag = null;
  }
  function resetLaneCachedAppState(lane) {
    lane.currentRoute = null;
    lane.currentTheme = null;
    lane.currentSessionId = null;
    lane.currentSessionTag = null;
  }
  function syncSlotFromLane(st, lane) {
    st.simId = lane.simId;
    st.currentRoute = lane.currentRoute;
    st.currentTheme = lane.currentTheme;
    st.currentPosture = lane.activePosture;
    st.currentSessionId = lane.currentSessionId;
    st.currentSessionTag = lane.currentSessionTag;
  }
  function syncLaneFromSlot(lane, st) {
    if (lane.activeSlotId !== st.slot.id)
      return;
    lane.currentRoute = st.currentRoute;
    lane.currentTheme = st.currentTheme;
    if (st.currentPosture && POSTURES.has(st.currentPosture)) {
      lane.activePosture = st.currentPosture;
    } else if (st.currentPosture === null) {
      lane.activePosture = null;
    }
    lane.currentSessionId = st.currentSessionId;
    lane.currentSessionTag = st.currentSessionTag;
  }
  async function parkActiveLaneSlot(lane, exceptSlotId) {
    if (!lane.activeSlotId || lane.activeSlotId === exceptSlotId)
      return;
    const prev = slotStates.get(lane.activeSlotId);
    if (prev) {
      await closeSlotStreams(prev);
      prev.simId = null;
      if (prev.status === "ready") {
        prev.status = "standby";
      }
    }
    await stopLaneScreencast(lane);
    lane.activeSlotId = null;
  }
  async function teardownLane(lane) {
    await parkActiveLaneSlot(lane);
    await stopLaneScreencast(lane);
    const prevSimId = lane.simId;
    const nativeHost = lane.nativeHost;
    const ctx = lane.context;
    lane.nativeHost = undefined;
    lane.context = undefined;
    lane.page = undefined;
    lane.simId = null;
    lane.activeDevice = null;
    lane.activePosture = null;
    lane.appTarget = null;
    lane.appLabel = null;
    resetLaneCachedAppState(lane);
    if (nativeHost) {
      await nativeHost.cdp.close({ closeBrowser: true }).catch(() => {});
      if (prevSimId && bridgeMeta) {
        await runSim(prevSimId, ["close"], 4000).catch(() => {});
      }
      killManagedChild(nativeHost.proc, "SIGTERM");
      nativeHost.detachExit?.();
    }
    if (ctx) {
      await withContextGate(async () => {
        await ctx.close().catch(() => {});
      });
    }
  }
  async function ensureBridgeMeta() {
    if (bridgeMeta)
      return;
    for (let i = 0;i < 40 && !bridgeMeta; i++) {
      try {
        const meta = readBridgeMetadata();
        if (await fetch(`http://127.0.0.1:${meta.bridgePort}/`, {
          signal: AbortSignal.timeout(1000)
        }).catch(() => null)) {
          bridgeMeta = meta;
          break;
        }
      } catch {}
      await Bun.sleep(500);
    }
    bridgeMeta ??= readBridgeMetadata();
  }
  async function ensureSharedBrowser() {
    await ensureBridgeMeta();
    if (sharedBrowser?.isConnected() && bridgeMeta)
      return;
    if (browserLaunchPromise)
      return browserLaunchPromise;
    browserLaunchPromise = (async () => {
      await ensureBridgeMeta();
      const binary = resolveDaemonChromiumBinary();
      const browser = await launchCdpBrowser({
        ...binary ? { executablePath: binary.executablePath, isHeadlessShell: binary.isHeadlessShell } : {},
        extraArgs: buildChromiumLaunchArgs(process.platform, bridgeMeta.spki)
      });
      attachBrowserExitCleanup(browser);
      if (shuttingDown) {
        await browser.close().catch(() => {});
        return;
      }
      browser.once("disconnected", () => {
        if (sharedBrowser !== browser)
          return;
        sharedBrowser = null;
        browser.close().catch(() => {});
        for (const lane of lanes.values()) {
          if (!lane.context)
            continue;
          const active = lane.activeSlotId ? slotStates.get(lane.activeSlotId) : undefined;
          if (active) {
            closeSlotStreams(active);
            active.simId = null;
            resetSlotState(active);
            if (active.status === "ready") {
              active.status = "standby";
            }
          }
          stopLaneScreencast(lane);
          lane.context = undefined;
          lane.page = undefined;
          lane.simId = null;
          lane.activeSlotId = null;
          lane.activeDevice = null;
          lane.activePosture = null;
          lane.appTarget = null;
          lane.appLabel = null;
          resetLaneCachedAppState(lane);
        }
      });
      sharedBrowser = browser;
    })();
    try {
      await browserLaunchPromise;
    } finally {
      browserLaunchPromise = null;
    }
  }
  async function listConnectedSims() {
    if (!bridgeMeta)
      return [];
    const res = await runRuntime(["list", "--json", "--port", String(bridgeMeta.bridgePort)], 6000);
    if (!res.ok)
      return [];
    const out = [];
    const parseEntries = (arr) => {
      for (const item of arr) {
        if (!item || typeof item !== "object")
          continue;
        const obj = item;
        const id = typeof obj.id === "string" ? obj.id : typeof obj.simId === "string" ? obj.simId : null;
        if (!id)
          continue;
        const meta = obj.meta && typeof obj.meta === "object" ? obj.meta : null;
        const rawPort = meta?.peachCdpPort ?? obj.peachCdpPort ?? obj.cdpPort;
        const cdpPort = typeof rawPort === "number" && rawPort > 0 ? rawPort : undefined;
        const device = typeof obj.device === "string" ? obj.device : undefined;
        out.push({ id, cdpPort, device });
      }
    };
    try {
      const parsed = JSON.parse(res.stdout);
      if (Array.isArray(parsed))
        parseEntries(parsed);
      else if (parsed && typeof parsed === "object") {
        const obj = parsed;
        if (Array.isArray(obj.sims))
          parseEntries(obj.sims);
        else if (Array.isArray(obj.items))
          parseEntries(obj.items);
      }
    } catch {
      const trimmed = res.stdout.trim();
      const idx = trimmed.indexOf("[");
      const end = trimmed.lastIndexOf("]");
      if (idx >= 0 && end > idx) {
        try {
          const parsed = JSON.parse(trimmed.slice(idx, end + 1));
          if (Array.isArray(parsed))
            parseEntries(parsed);
        } catch {}
      }
    }
    return out;
  }
  async function launchNativeHostLane(lane, st, localPort, posture) {
    if (shuttingDown || !bridgeMeta || !shouldUseLinuxNativeHost({
      nativeHostInfo,
      slot: st.slot,
      localPort,
      disabledReason: nativeHostDisabledReason
    })) {
      return false;
    }
    let cdpPort;
    try {
      cdpPort = await pickFreeLoopbackPort();
    } catch {
      return false;
    }
    if (shuttingDown)
      return false;
    const openArgs = buildNativeHostOpenArgs({
      slot: st.slot,
      posture,
      localPort,
      bridgePort: bridgeMeta.bridgePort,
      cdpPort,
      resolution
    });
    if (!openArgs)
      return false;
    const chromium = resolveDaemonChromiumBinary();
    const spawnEnv = {
      ...ENV_WITH_PATH,
      ...chromium && !process.env.PEACH_CHROMIUM_EXECUTABLE ? { PEACH_CHROMIUM_EXECUTABLE: chromium.executablePath } : {}
    };
    const proc = spawnChildProcess(RUNTIME_BIN, openArgs, {
      env: spawnEnv,
      stdio: "ignore",
      detached: process.platform !== "win32"
    });
    proc.unref();
    const detachExit = attachChildExitCleanup(proc);
    let exitedCode = null;
    proc.on("error", () => {
      exitedCode = -1;
      detachExit();
    });
    proc.once("exit", (code, sig) => {
      exitedCode = code ?? (sig ? -1 : 0);
      detachExit();
    });
    const cleanupFailedAttempt = async (reason, cdpHandle, ownedSimId) => {
      if (!shuttingDown)
        nativeHostDisabledReason = reason;
      if (cdpHandle) {
        await cdpHandle.close({ closeBrowser: true }).catch(() => {});
      } else {
        await closeRemoteCdpBrowser(cdpPort, 600).catch(() => false);
      }
      if (ownedSimId)
        await runSim(ownedSimId, ["close"], 4000).catch(() => {});
      killManagedChild(proc, "SIGTERM");
      detachExit();
      return false;
    };
    if (shuttingDown) {
      return cleanupFailedAttempt("shutting-down");
    }
    const cdpHandle = await connectRemoteCdpPage(cdpPort, resolution === "low" ? 1 : 2, 15000, () => shuttingDown || exitedCode !== null && exitedCode !== 0);
    if (!cdpHandle || shuttingDown) {
      return cleanupFailedAttempt(shuttingDown ? "shutting-down" : "native-host-cdp-connect-failed", cdpHandle);
    }
    const otherLaneSimIds = new Set([...lanes.values()].filter((l) => l.id !== lane.id && l.simId).map((l) => l.simId));
    let foundSimId = await waitForSimId(cdpHandle.page, 6000);
    if (!foundSimId && !shuttingDown) {
      const sims = await listConnectedSims();
      const matched = sims.find((s) => s.cdpPort === cdpPort && !otherLaneSimIds.has(s.id));
      if (matched)
        foundSimId = matched.id;
    }
    if (!foundSimId || otherLaneSimIds.has(foundSimId) || shuttingDown) {
      return cleanupFailedAttempt(shuttingDown ? "shutting-down" : "native-host-sim-id-missing", cdpHandle, foundSimId && !otherLaneSimIds.has(foundSimId) ? foundSimId : null);
    }
    cdpHandle.onDisconnected(() => {
      if (lane.nativeHost?.cdp !== cdpHandle)
        return;
      const prevSimId = lane.simId;
      const prevProc = lane.nativeHost?.proc;
      const prevDetach = lane.nativeHost?.detachExit;
      const active = lane.activeSlotId ? slotStates.get(lane.activeSlotId) : undefined;
      if (active) {
        closeSlotStreams(active);
        active.simId = null;
        resetSlotState(active);
        if (active.status === "ready")
          active.status = "standby";
      }
      stopLaneScreencast(lane);
      lane.nativeHost = undefined;
      lane.page = undefined;
      lane.simId = null;
      lane.activeSlotId = null;
      lane.activeDevice = null;
      lane.activePosture = null;
      lane.appTarget = null;
      lane.appLabel = null;
      resetLaneCachedAppState(lane);
      if (prevSimId && bridgeMeta) {
        runSim(prevSimId, ["close"], 4000).catch(() => {});
      }
      killManagedChild(prevProc, "SIGTERM");
      prevDetach?.();
    });
    lane.nativeHost = { proc, detachExit, cdp: cdpHandle, cdpPort };
    lane.page = cdpHandle.page;
    lane.simId = foundSimId;
    return true;
  }
  const commitFrame = (st, bytes) => {
    const lane = laneForSlot(st);
    if (!isLaneLive(lane) || lane.activeSlotId !== st.slot.id)
      return bytes;
    const hash = Bun.hash(bytes);
    st.status = "ready";
    st.error = undefined;
    if (hash !== st.frameHash) {
      st.frameHash = hash;
      st.frameBase64 = bytes.toString("base64");
    }
    return bytes;
  };
  async function captureSlotState(st, opts) {
    if (!bridgeMeta)
      return null;
    const lane = laneForSlot(st);
    const activePage = lane.activeSlotId === st.slot.id ? lane.page : undefined;
    const captured = await captureSlotWithPeachState({
      slot: st,
      simId: st.simId,
      includeErrors: opts?.includeErrors,
      runPeachState: st.simId ? () => runSim(st.simId, ["state", "--json"], 12000) : undefined,
      captureNoShellScreenshot: st.simId ? async () => {
        const out = `/tmp/disposabl-canvas-${canvasPort}-${st.slot.id}-${crypto.randomUUID().slice(0, 8)}.png`;
        try {
          const res = await runSim(st.simId, ["screenshot", "--no-shell", "--output", out], 12000);
          if (res.ok && existsSync2(out)) {
            return Buffer.from(await Bun.file(out).arrayBuffer());
          }
          return null;
        } finally {
          rmSync2(out, { force: true });
        }
      } : undefined,
      captureCdpFallback: () => captureValidatedFrame({
        slot: st,
        page: activePage,
        captureSimScreenshot: st.simId ? async () => {
          const out = `/tmp/disposabl-canvas-${canvasPort}-${st.slot.id}-${crypto.randomUUID().slice(0, 8)}.png`;
          try {
            if ((await runSim(st.simId, ["screenshot", "--output", out], 12000)).ok && existsSync2(out)) {
              return Buffer.from(await Bun.file(out).arrayBuffer());
            }
            return null;
          } finally {
            rmSync2(out, { force: true });
          }
        } : undefined
      }),
      getErrors: st.simId ? async () => {
        const err = await runSim(st.simId, ["get", "errors", "5"], 8000);
        return filterBenignRuntimeErrors(err.stdout || err.stderr);
      } : undefined
    });
    if (!captured)
      return null;
    commitFrame(st, captured.png);
    st.lastNodes = captured.nodes;
    if (captured.errors !== undefined) {
      st.lastErrors = captured.errors;
    }
    return captured;
  }
  async function captureSlotFrame(st) {
    const captured = await captureSlotState(st);
    return captured ? captured.png : null;
  }
  async function waitForSimId(page, timeoutMs = 15000) {
    for (const deadline = Date.now() + timeoutMs;Date.now() < deadline; ) {
      try {
        const m = (await page.title()).match(/\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/i);
        if (m)
          return m[1];
      } catch {}
      await Bun.sleep(200);
    }
    return null;
  }
  async function navigateSlot(st, target, label, opts) {
    await ensureBridgeMeta();
    if (!bridgeMeta)
      return;
    const lane = laneForSlot(st);
    const wantPosture = st.slot.foldable ? st.posture ?? st.slot.posture ?? "closed" : undefined;
    const plan = planLaneActivation({
      lane: {
        live: isLaneLive(lane),
        simId: lane.simId,
        activeSlotId: lane.activeSlotId,
        activeDevice: lane.activeDevice,
        activePosture: lane.activePosture,
        appTarget: lane.appTarget
      },
      slot: st.slot,
      wantPosture,
      target,
      forceReload: opts?.forceReload,
      explicitLoad: opts?.explicitLoad
    });
    st.error = undefined;
    st.appTarget = target;
    st.appLabel = target ? label || (/^\d+$/.test(target) ? `:${target}` : target) : null;
    st.posture = wantPosture;
    st.ptW = plan.wantViewport.width;
    st.ptH = plan.wantViewport.height;
    if (plan.mode !== "cold-boot" && lane.simId) {
      st.status = "booting";
      const priorSessionId = lane.currentSessionId;
      try {
        if (lane.activeSlotId && lane.activeSlotId !== st.slot.id) {
          await parkActiveLaneSlot(lane, st.slot.id);
        }
        let deviceReloaded = false;
        if (plan.mode === "in-place") {
          const switched = await executeInPlaceLaneSwitch({
            plan,
            simId: lane.simId,
            slot: st.slot,
            hasTarget: Boolean(target),
            runSim,
            setViewportSize: lane.page ? (vp) => lane.page.setViewportSize(vp) : undefined,
            refreshSimId: lane.page ? () => waitForSimId(lane.page, 2000) : undefined,
            waitTenantMount: (simId, timeoutMs) => waitForTenantAppMount((expr, evalMs) => evalTenantJs(simId, expr, evalMs), timeoutMs)
          });
          if (!switched.ok) {
            throw new Error(`in-place switch failed (${switched.reason})`);
          }
          deviceReloaded = switched.deviceReloaded;
          lane.simId = switched.simId;
          lane.activeDevice = switched.activeDevice;
          lane.activePosture = switched.activePosture;
          if (switched.deviceReloaded) {
            resetLaneCachedAppState(lane);
          }
        }
        lane.activeSlotId = st.slot.id;
        lane.appTarget = target;
        lane.appLabel = st.appLabel;
        lane.lastUsedAt = Date.now();
        syncSlotFromLane(st, lane);
        if (plan.needsSessionReset || plan.needsRouteReset) {
          const resetRes = await resetSharedLaneOnExplicitLoad({
            priorSessionId,
            deviceReloaded,
            needsSessionReset: plan.needsSessionReset,
            needsRouteReset: plan.needsRouteReset,
            clearSession: async () => {
              const stateRef = {
                slotId: st.slot.id,
                simId: lane.simId,
                currentSessionId: lane.currentSessionId,
                currentSessionTag: lane.currentSessionTag,
                currentRoute: lane.currentRoute
              };
              const out = await applyCanvasAuthHandoff({
                state: stateRef,
                requestedSessionId: "signed-out",
                requestedSessionTag: "signed-out",
                force: true,
                handoffStore,
                canvasPort: server?.port ?? canvasPort,
                evalTenantJs: (expr, timeoutMs) => evalTenantJs(lane.simId, expr, timeoutMs)
              });
              if (out.ok && out.supported) {
                lane.currentSessionId = "signed-out";
                lane.currentSessionTag = "signed-out";
                lane.currentRoute = null;
                syncSlotFromLane(st, lane);
              }
              return out;
            },
            navigateHome: async () => {
              try {
                const nav = await navigateRoute(st, "/", { noCapture: true, force: true });
                return { ok: true, skipped: nav.skipped };
              } catch {
                return { ok: false };
              }
            }
          });
          if (!resetRes.ok) {
            throw new Error(`explicit-load state reset failed (${resetRes.reason})`);
          }
          if (resetRes.sessionCleared) {
            await Bun.sleep(200);
          }
        }
        if (plan.mode === "in-place" && lane.page) {
          await waitForDisplayReady(lane.page, st, 2500);
        }
        st.lastJpeg = undefined;
        st.lastJpegAt = 0;
        if (!opts?.skipCapture) {
          const captured = await captureSlotState(st, { includeErrors: true });
          if (!captured)
            throw new Error("Failed to capture simulator screen after switch");
        } else {
          st.status = "ready";
        }
        if (st.streamClients.size > 0)
          ensureScreencast(st);
        st.lastUsedAt = Date.now();
        return;
      } catch {}
    }
    st.status = "booting";
    resetSlotState(st);
    try {
      await teardownLane(lane);
      if (maxLiveSims < MAX_LIVE_SIMS) {
        for (const other of lanes.values()) {
          if (other.id !== lane.id && isLaneLive(other)) {
            await teardownLane(other);
          }
        }
      }
      const localPort = resolveNativeHostLocalDevPort(target);
      let bootedViaNativeHost = false;
      if (shouldUseLinuxNativeHost({
        nativeHostInfo,
        slot: st.slot,
        localPort,
        disabledReason: nativeHostDisabledReason
      }) && localPort !== null) {
        bootedViaNativeHost = await launchNativeHostLane(lane, st, localPort, wantPosture);
      }
      if (!bootedViaNativeHost) {
        await ensureSharedBrowser();
        if (!sharedBrowser || !bridgeMeta) {
          throw new Error("Shared CDP browser unavailable");
        }
        let rawCtx;
        let rawPage;
        await withContextGate(async () => {
          rawCtx = await sharedBrowser.newContext({
            viewport: plan.wantViewport,
            ignoreHTTPSErrors: true,
            deviceScaleFactor: resolution === "low" ? 1 : 2
          });
          rawPage = await rawCtx.newPage();
          lane.context = rawCtx;
          lane.page = wrapCdpPage(rawCtx, rawPage);
          lane.lastUsedAt = Date.now();
        });
        await rawPage.bringToFront();
        await rawPage.goto(buildTargetUrl(bridgeMeta, st.slot, wantPosture, target, resolution), {
          waitUntil: "domcontentloaded",
          timeout: 30000
        });
        lane.simId = await waitForSimId(lane.page, 18000);
      }
      lane.activeSlotId = st.slot.id;
      lane.activeDevice = st.slot.device;
      lane.activePosture = st.slot.foldable ? "closed" : null;
      lane.appTarget = target;
      lane.appLabel = st.appLabel;
      resetLaneCachedAppState(lane);
      st.simId = lane.simId;
      if (lane.simId && target) {
        await Bun.sleep(bootedViaNativeHost ? 300 : 600);
        for (let a = 0;a < 2; a++) {
          const maxMs = a === 0 ? "8000" : "6000";
          const timeoutMs = a === 0 ? 11000 : 9000;
          if ((await runSim(lane.simId, ["wait", "ready", "--max-ms", maxMs], timeoutMs)).ok)
            break;
          if (lane.page) {
            const nextId = await waitForSimId(lane.page, 3000);
            if (nextId && nextId !== lane.simId) {
              lane.simId = nextId;
              st.simId = nextId;
            }
          }
          await Bun.sleep(800);
        }
        await waitForTenantAppMount((expr, timeoutMs) => evalTenantJs(lane.simId, expr, timeoutMs), 4000);
        if (st.slot.foldable && wantPosture && wantPosture !== "closed") {
          await lane.page?.setViewportSize(plan.wantViewport).catch(() => {});
          const pr = await runSim(lane.simId, ["device", "posture", wantPosture], 8000);
          if (pr.ok)
            lane.activePosture = wantPosture;
          await Bun.sleep(260);
        } else if (st.slot.foldable && wantPosture) {
          lane.activePosture = wantPosture;
        }
      } else {
        if (st.slot.foldable) {
          lane.activePosture = wantPosture ?? st.slot.posture ?? "closed";
        }
        await Bun.sleep(1800);
      }
      syncSlotFromLane(st, lane);
      if (lane.page)
        await waitForDisplayReady(lane.page, st, 3500);
      const captured = await captureSlotState(st, { includeErrors: true });
      if (!captured)
        throw new Error("Failed to capture simulator screen");
      if (captured.errors === undefined && st.simId) {
        const err = await runSim(st.simId, ["get", "errors", "5"], 8000);
        st.lastErrors = filterBenignRuntimeErrors(err.stdout || err.stderr);
      }
      if (st.streamClients.size > 0)
        ensureScreencast(st);
      lane.lastUsedAt = Date.now();
      st.lastUsedAt = lane.lastUsedAt;
    } catch (err) {
      await closeSlotStreams(st);
      await teardownLane(lane);
      resetSlotState(st);
      st.simId = null;
      st.status = "error";
      st.error = err instanceof Error ? err.message.slice(0, 140) : String(err);
    }
  }
  const ensureSlotActive = async (st, opts) => {
    if (isSlotActiveOnLane(st)) {
      const now = Date.now();
      laneForSlot(st).lastUsedAt = now;
      st.lastUsedAt = now;
      return true;
    }
    await navigateSlot(st, st.appTarget, st.appLabel, { skipCapture: opts?.skipCapture });
    return isSlotActiveOnLane(st);
  };
  async function applyPosture(s, posture, opts) {
    const lane = laneForSlot(s);
    if (!opts?.force && s.currentPosture === posture && isSlotActiveOnLane(s)) {
      const now = Date.now();
      lane.lastUsedAt = now;
      s.lastUsedAt = now;
      return { ok: true, output: "posture unchanged", skipped: true };
    }
    const vp = viewportForSlot(s.slot, posture);
    s.posture = posture;
    s.ptW = vp.width;
    s.ptH = vp.height;
    if (await ensureSlotActive(s, { skipCapture: opts?.noCapture }) && s.simId && bridgeMeta) {
      if (!opts?.force && s.currentPosture === posture) {
        return { ok: true, output: "posture unchanged", skipped: true };
      }
      await lane.page?.setViewportSize(vp).catch(() => {});
      const res = await runSim(s.simId, ["device", "posture", posture]);
      if (res.ok) {
        s.currentPosture = posture;
        lane.activePosture = posture;
        s.lastJpeg = undefined;
        s.lastJpegAt = 0;
      }
      if (!opts?.noCapture) {
        await Bun.sleep(260);
        if (lane.page)
          await waitForDisplayReady(lane.page, s, 2000);
        await captureSlotFrame(s);
      }
      return { ok: res.ok, output: res.stdout || res.stderr };
    }
    return { ok: false, output: `slot '${s.slot.id}' failed to activate` };
  }
  async function executeSimStep(s, simArgs, opts) {
    const lane = laneForSlot(s);
    if (simArgs[0] === "get" && simArgs[1] === "errors") {
      if (isSlotActiveOnLane(s) && s.simId && bridgeMeta) {
        const r = await runSim(s.simId, simArgs), out = filterBenignRuntimeErrors(r.stdout || r.stderr);
        s.lastErrors = out;
        return { id: s.slot.id, simId: s.simId, ok: r.ok, output: out };
      }
      return {
        id: s.slot.id,
        simId: null,
        ok: true,
        output: s.lastErrors || "(standby \u2014 no errors captured)"
      };
    }
    if (simArgs[0] === "device" && simArgs[1] === "posture" && POSTURES.has(simArgs[2]) && s.slot.foldable) {
      const result = await applyPosture(s, simArgs[2], {
        noCapture: opts?.skipCapture,
        force: opts?.force
      });
      return { id: s.slot.id, simId: s.simId, ...result };
    }
    if (!await ensureSlotActive(s, { skipCapture: opts?.skipCapture }) || !s.simId || !bridgeMeta) {
      return {
        id: s.slot.id,
        simId: null,
        ok: false,
        output: `slot '${s.slot.id}' failed to activate`
      };
    }
    if (simArgs[0] === "canvas-route") {
      try {
        const nav = await navigateRoute(s, simArgs[1], {
          noCapture: opts?.skipCapture,
          force: opts?.force
        });
        return {
          id: s.slot.id,
          simId: s.simId,
          ok: true,
          output: nav.skipped ? "route unchanged" : simArgs[1],
          ...nav.skipped ? { skipped: true } : {}
        };
      } catch (err) {
        return {
          id: s.slot.id,
          simId: s.simId,
          ok: false,
          output: err instanceof Error ? err.message : "Navigation failed"
        };
      }
    }
    if (shouldSkipThemeSetting(simArgs, s.currentTheme, Boolean(opts?.force))) {
      return {
        id: s.slot.id,
        simId: s.simId,
        ok: true,
        output: "theme unchanged",
        skipped: true
      };
    }
    if (simArgs[0] === "device" && simArgs[1] === "posture" && simArgs[2] && !opts?.force && s.currentPosture === simArgs[2]) {
      return {
        id: s.slot.id,
        simId: s.simId,
        ok: true,
        output: "posture unchanged",
        skipped: true
      };
    }
    const r = await runSim(s.simId, simArgs, opts?.timeoutMs);
    const groupedCount = opts?.groupedCount ?? 1;
    let effectiveOk = r.ok;
    let output = r.stdout || r.stderr;
    let stepOutputs;
    let failedIndex;
    if (simArgs[0] === "do" && groupedCount > 1) {
      const parsed = parsePeachDoChainResult(r.stdout, groupedCount, r.ok);
      effectiveOk = r.ok && parsed.ok;
      if (parsed.stepOutputs)
        stepOutputs = parsed.stepOutputs;
      if (!effectiveOk) {
        if (parsed.errorOutput)
          output = parsed.errorOutput;
        if (parsed.failedIndex !== undefined)
          failedIndex = parsed.failedIndex;
      }
    }
    if (effectiveOk) {
      applySimCacheUpdates(s, simArgs);
      syncLaneFromSlot(lane, s);
    }
    if (MUTATING_VERBS.has(simArgs[0]) && !opts?.skipCapture) {
      await Bun.sleep(150);
      await captureSlotFrame(s);
    }
    return {
      id: s.slot.id,
      simId: s.simId,
      ok: effectiveOk,
      output,
      ...stepOutputs ? { stepOutputs } : {},
      ...failedIndex !== undefined ? { failedIndex } : {}
    };
  }
  async function handleShutdown() {
    if (shuttingDown)
      return;
    shuttingDown = true;
    handoffStore.clear();
    for (const st of slotStates.values()) {
      await closeSlotStreams(st);
    }
    for (const lane of lanes.values()) {
      await teardownLane(lane).catch(() => {});
    }
    try {
      server?.stop(true);
    } catch {}
    if (sharedBrowser) {
      await sharedBrowser.close().catch(() => {});
      sharedBrowser = null;
    }
    for (const p of [...tunnels.keys()])
      stopTunnel(p, { closeReason: "Disposabl Canvas stopped" });
    process.exit(0);
  }
  process.on("SIGINT", handleShutdown);
  process.on("SIGTERM", handleShutdown);
  const jsonBody = (req) => req.json().catch(() => ({}));
  const errRes = (error, status = 400) => Response.json({ error }, { status });
  server = Bun.serve({
    port: canvasPort,
    hostname: canvasHost,
    idleTimeout: 120,
    async fetch(req, srv) {
      const url = new URL(req.url), p = url.pathname, post = req.method === "POST";
      if (p === "/tunnel") {
        const port = Number(url.searchParams.get("port") ?? 3100);
        if (!Number.isInteger(port) || port < 3000 || port > 9999 || port === canvasPort || port === bridgePort)
          return errRes(`Invalid tunnel port ${port}`);
        return srv.upgrade(req, {
          data: {
            kind: "tunnel",
            port,
            tunnelId: url.searchParams.get("id")?.trim() || crypto.randomUUID()
          }
        }) ? undefined : new Response("Tunnel upgrade failed", { status: 400 });
      }
      if (p === "/health") {
        const clients = [...slotStates.values()].reduce((n, s) => n + s.streamClients.size, 0);
        const liveSims = [...lanes.values()].filter((l) => isLaneLive(l)).length;
        return Response.json({
          ok: true,
          apiSim: true,
          batchStopsOnError: true,
          canvasRoute: true,
          capabilities: {
            canvasRoute: true,
            canvasAuth: true,
            frameless: true,
            batch: true,
            stream: true,
            skipCapture: true,
            peachState: true,
            sharedIosLane: true
          },
          canvasPort,
          bridgePort: bridgeMeta?.bridgePort ?? bridgePort,
          activeRuntime: bridgeMeta?.activeRuntime ?? null,
          nativeHostAvailable: nativeHostInfo.available,
          busy: activeRequests > 0,
          idleSeconds: lastActivityAt ? Math.floor((Date.now() - lastActivityAt) / 1000) : null,
          total: SLOTS.length,
          maxActive: advertisedMaxActive,
          maxLiveSims,
          liveSims,
          clients,
          tunnels: [...tunnels.keys()],
          items: [...slotStates.values()].map((s) => serializeSlot(s, false))
        });
      }
      if (p.startsWith("/__canvas_handoff/") && req.method === "GET") {
        const remoteIp = srv.requestIP(req)?.address;
        if (!isLoopbackAddress(remoteIp) || req.headers.has("x-forwarded-for") || req.headers.has("forwarded")) {
          return Response.json({ error: "Forbidden" }, { status: 403, headers: { "Cache-Control": "no-store" } });
        }
        const nonce = p.slice("/__canvas_handoff/".length);
        const payload = handoffStore.consume(nonce);
        if (!payload) {
          return Response.json({ error: "Handoff nonce not found or expired" }, { status: 404, headers: { "Cache-Control": "no-store" } });
        }
        return Response.json(payload, {
          status: 200,
          headers: { "Cache-Control": "no-store", Pragma: "no-cache" }
        });
      }
      if (p === "/api/stream" && req.method === "GET") {
        const slotId = url.searchParams.get("slot") || "ios-17-pro";
        const st = slotStates.get(slotId);
        if (!st)
          return errRes(`slot '${slotId}' not found`, 404);
        let controllerRef = null;
        let cleaned = false;
        const cleanup = () => {
          if (cleaned)
            return;
          cleaned = true;
          req.signal.removeEventListener("abort", cleanup);
          const ctrl = controllerRef;
          controllerRef = null;
          if (ctrl) {
            st.streamClients.delete(ctrl);
            try {
              ctrl.close();
            } catch {}
          }
          if (st.streamClients.size === 0)
            stopScreencast(st);
        };
        req.signal.addEventListener("abort", cleanup, { once: true });
        const stream = new ReadableStream({
          async start(controller) {
            controllerRef = controller;
            if (req.signal.aborted) {
              cleanup();
              return;
            }
            st.streamClients.add(controller);
            try {
              const lane = laneForSlot(st);
              let activated = isSlotActiveOnLane(st);
              if (!activated) {
                activated = await enqueueSlot(st.slot.id, (s) => ensureSlotActive(s));
              }
              const activePage = lane.activeSlotId === st.slot.id ? lane.page : undefined;
              if (cleaned || !controllerRef || !st.streamClients.has(controller) || req.signal.aborted || !activated || !activePage || st.status !== "ready") {
                cleanup();
                return;
              }
              let firstJpeg = st.lastJpeg && Date.now() - st.lastJpegAt < 2000 ? st.lastJpeg : null;
              if (!firstJpeg && activePage) {
                try {
                  const clip = await captureDisplayClip(activePage, st);
                  const shot = await activePage.screenshot({
                    type: "jpeg",
                    quality: 80,
                    ...clip ? { clip } : {}
                  });
                  if (shot.byteLength > 0) {
                    firstJpeg = shot;
                    st.lastJpeg = shot;
                    st.lastJpegAt = Date.now();
                  }
                } catch {
                  firstJpeg = null;
                }
              }
              if (cleaned || !controllerRef || !st.streamClients.has(controller) || req.signal.aborted || lane.activeSlotId !== st.slot.id || !lane.page || st.status !== "ready") {
                cleanup();
                return;
              }
              if (firstJpeg) {
                try {
                  controller.enqueue(formatMjpegChunk(firstJpeg));
                } catch {
                  cleanup();
                  return;
                }
              }
              if (!cleaned && controllerRef && st.streamClients.has(controller) && !req.signal.aborted && lane.activeSlotId === st.slot.id && lane.page && st.status === "ready") {
                ensureScreencast(st);
              }
            } catch {
              cleanup();
            }
          },
          cancel() {
            cleanup();
          }
        });
        return new Response(stream, {
          headers: {
            "Content-Type": "multipart/x-mixed-replace; boundary=canvasframe",
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no",
            Connection: "keep-alive"
          }
        });
      }
      const isTrackedOp = post && (p === "/api/load" || p === "/api/clear" || p === "/api/capture" || p === "/api/record" || p === "/api/canvas-auth" || p === "/api/sim" || p === "/api/sim/batch");
      if (isTrackedOp) {
        activeRequests += 1;
        lastActivityAt = Date.now();
      }
      try {
        if ((p === "/api/load" || p === "/api/clear") && post) {
          const isLoad = p === "/api/load", body = await jsonBody(req), target = isLoad ? body.target?.trim() : null;
          if (isLoad && !target)
            return errRes("target port or URL is required");
          const chosen = resolveSlots(body.slots);
          if (!chosen.length)
            return errRes(`slot '${String(body.slots)}' not found`, 404);
          for (const st of chosen) {
            st.touched = true;
            st.loadGen++;
          }
          const reloadedLanes = new Set;
          const forceReloadSlotIds = new Set;
          if (isLoad) {
            for (const st of chosen) {
              const laneId = laneIdForSlot(st.slot);
              if (!reloadedLanes.has(laneId)) {
                reloadedLanes.add(laneId);
                forceReloadSlotIds.add(st.slot.id);
              }
            }
          }
          await runPool(chosen, (st) => enqueueSlot(st.slot.id, (s) => navigateSlot(s, target ?? null, isLoad ? body.appName : null, {
            explicitLoad: isLoad,
            forceReload: forceReloadSlotIds.has(st.slot.id)
          })));
          const items = chosen.map((s) => serializeSlot(s, false));
          return Response.json(isLoad ? { ok: true, target, loaded: items } : { ok: true, cleared: items });
        }
        if (p === "/api/capture" && post) {
          const body = await jsonBody(req), chosen = resolveSlots(body.slots);
          if (!chosen.length)
            return errRes(`slot '${String(body.slots)}' not found`, 404);
          const dir = body.dir || body.outDir || "/tmp/disposabl-canvas-shots", files = [];
          if (!body.includeData)
            mkdirSync(dir, { recursive: true });
          await runPool(chosen, (st) => enqueueSlot(st.slot.id, async (s) => {
            let bytes = null;
            let nodes;
            let errors;
            if (isSlotActiveOnLane(s)) {
              const cap = await captureSlotState(s, { includeErrors: true });
              bytes = cap?.png ?? null;
              nodes = cap?.nodes;
              errors = cap?.errors;
            } else if (body.fresh || !s.frameBase64) {
              if (await ensureSlotActive(s, { skipCapture: true })) {
                const cap = await captureSlotState(s, { includeErrors: true });
                bytes = cap?.png ?? null;
                nodes = cap?.nodes;
                errors = cap?.errors;
              }
            } else {
              bytes = Buffer.from(s.frameBase64, "base64");
              nodes = s.lastNodes;
              errors = s.lastErrors;
            }
            if (!bytes)
              return;
            const out = path.join(dir, `${s.slot.id}.png`);
            if (!body.includeData)
              writeFileSync(out, bytes);
            const activePosture = s.currentPosture && POSTURES.has(s.currentPosture) ? s.currentPosture : s.posture;
            files.push(formatCaptureFileEntry({
              slot: s.slot,
              posture: activePosture,
              outPath: out,
              bytes,
              includeData: Boolean(body.includeData),
              nodes,
              errors
            }));
          }));
          return Response.json({ ok: true, dir, files });
        }
        if (p === "/api/record" && post) {
          const body = await jsonBody(req), slotId = body.id || "ios-17-pro", st = slotStates.get(slotId);
          if (!st)
            return errRes(`slot '${slotId}' not found`, 404);
          const out = body.includeData ? `/tmp/disposabl-canvas-rec-${crypto.randomUUID()}.mp4` : path.resolve(body.output || "/tmp/disposabl-canvas.mp4"), duration = Math.max(2, Math.min(30, Number(body.duration ?? 5) || 5));
          mkdirSync(path.dirname(out), { recursive: true });
          let res = {
            ok: false,
            bytes: 0
          };
          try {
            await enqueueSlot(st.slot.id, async (s) => {
              if (!await ensureSlotActive(s) || !s.simId || !bridgeMeta) {
                res = { ok: false, bytes: 0, error: `slot '${slotId}' failed to activate` };
                return;
              }
              const rec = await runSim(s.simId, ["record", "--format", "mp4", "--duration", String(duration), "--output", out], (duration + 25) * 1000);
              if (rec.ok && existsSync2(out)) {
                const b = Buffer.from(await Bun.file(out).arrayBuffer());
                res = b.byteLength > 0 ? {
                  ok: true,
                  bytes: b.byteLength,
                  ...body.includeData ? { dataBase64: b.toString("base64") } : {}
                } : { ok: false, bytes: 0, error: "recorded file is empty" };
              } else
                res = {
                  ok: false,
                  bytes: 0,
                  error: (rec.stderr || rec.stdout || "simulator record failed").trim()
                };
            });
          } finally {
            if (body.includeData)
              rmSync2(out, { force: true });
          }
          return res.ok ? Response.json({
            ok: true,
            id: st.slot.id,
            path: body.includeData ? null : out,
            bytes: res.bytes,
            ...res.dataBase64 ? { dataBase64: res.dataBase64 } : {}
          }) : errRes(res.error || "record failed", 500);
        }
        if (p === "/api/canvas-auth" && post) {
          const body = await jsonBody(req);
          const slotId = body.slotId || body.slot || body.id || "ios-17-pro";
          const target = slotStates.get(slotId);
          if (!target)
            return errRes(`slot '${slotId}' not found`, 404);
          if (body.sessionId !== undefined && body.sessionId !== null && body.sessionId !== "signed-in" && body.sessionId !== "signed-out") {
            return errRes('sessionId must be "signed-in" or "signed-out" when provided.');
          }
          const explicitSessionId = body.sessionId === "signed-in" || body.sessionId === "signed-out" ? body.sessionId : undefined;
          let requestedSessionTag;
          if (body.sessionTag === undefined && explicitSessionId) {
            requestedSessionTag = explicitSessionId;
          } else if (typeof body.sessionTag !== "string" || body.sessionTag.trim().length === 0 || body.sessionTag.length > 256) {
            return errRes("Non-empty sessionTag string is required.");
          } else {
            requestedSessionTag = body.sessionTag.trim();
          }
          const effectiveSessionId = explicitSessionId ?? (requestedSessionTag === "signed-out" ? "signed-out" : "signed-in");
          if (effectiveSessionId === "signed-in" && requestedSessionTag === "signed-out" || effectiveSessionId === "signed-out" && requestedSessionTag !== "signed-out") {
            return errRes(`sessionId "${effectiveSessionId}" conflicts with sessionTag "${requestedSessionTag}".`);
          }
          let tokensObj = null;
          if (body.tokens !== undefined && body.tokens !== null) {
            if (typeof body.tokens !== "object" || Array.isArray(body.tokens)) {
              return errRes("tokens must be an object when provided.");
            }
            tokensObj = body.tokens;
            if (tokensObj.accessToken !== undefined && tokensObj.accessToken !== null && typeof tokensObj.accessToken !== "string") {
              return errRes("tokens.accessToken must be a string when provided.");
            }
            if (tokensObj.refreshToken !== undefined && tokensObj.refreshToken !== null && typeof tokensObj.refreshToken !== "string") {
              return errRes("tokens.refreshToken must be a string when provided.");
            }
          }
          if (body.accessToken !== undefined && body.accessToken !== null && typeof body.accessToken !== "string") {
            return errRes("accessToken must be a string when provided.");
          }
          if (body.refreshToken !== undefined && body.refreshToken !== null && typeof body.refreshToken !== "string") {
            return errRes("refreshToken must be a string when provided.");
          }
          const hasTokensField = body.tokens !== undefined;
          const rawAccessToken = hasTokensField ? tokensObj?.accessToken : body.accessToken;
          const rawRefreshToken = hasTokensField ? tokensObj?.refreshToken : body.refreshToken;
          const accessToken = effectiveSessionId === "signed-out" ? undefined : typeof rawAccessToken === "string" && rawAccessToken.length > 0 ? rawAccessToken : undefined;
          const refreshToken = effectiveSessionId === "signed-out" ? undefined : typeof rawRefreshToken === "string" && rawRefreshToken.length > 0 ? rawRefreshToken : undefined;
          if (effectiveSessionId === "signed-in" && (!accessToken || !refreshToken)) {
            return errRes("Both accessToken and refreshToken are required for signed-in session.");
          }
          const result = await enqueueSlot(target.slot.id, async (s) => {
            const lane = laneForSlot(s);
            if (!body.force && s.currentSessionId === effectiveSessionId && s.currentSessionTag === requestedSessionTag && isSlotActiveOnLane(s)) {
              const now = Date.now();
              lane.lastUsedAt = now;
              s.lastUsedAt = now;
              return {
                ok: true,
                id: s.slot.id,
                simId: s.simId,
                sessionId: s.currentSessionId,
                sessionTag: s.currentSessionTag,
                supported: true,
                applied: false,
                skipped: true
              };
            }
            if (!await ensureSlotActive(s, { skipCapture: true }) || !s.simId || !bridgeMeta) {
              return {
                ok: false,
                id: s.slot.id,
                simId: null,
                sessionId: s.currentSessionId,
                sessionTag: s.currentSessionTag,
                supported: false,
                applied: false,
                error: `slot '${slotId}' failed to activate`
              };
            }
            const stateRef = {
              slotId: s.slot.id,
              simId: s.simId,
              currentSessionId: s.currentSessionId,
              currentSessionTag: s.currentSessionTag,
              currentRoute: s.currentRoute
            };
            const out = await applyCanvasAuthHandoff({
              state: stateRef,
              requestedSessionId: effectiveSessionId,
              requestedSessionTag,
              accessToken,
              refreshToken,
              force: Boolean(body.force),
              handoffStore,
              canvasPort: server?.port ?? canvasPort,
              evalTenantJs: (expr, timeoutMs) => evalTenantJs(s.simId, expr, timeoutMs)
            });
            s.currentSessionId = stateRef.currentSessionId;
            s.currentSessionTag = stateRef.currentSessionTag;
            s.currentRoute = stateRef.currentRoute;
            syncLaneFromSlot(lane, s);
            if (out.ok && out.applied) {
              await Bun.sleep(350);
              if (lane.page)
                await waitForDisplayReady(lane.page, s, 1500);
            }
            const now = Date.now();
            lane.lastUsedAt = now;
            s.lastUsedAt = now;
            return out;
          });
          return Response.json(result, {
            status: result.ok ? 200 : 500,
            headers: { "Cache-Control": "no-store" }
          });
        }
        if (p === "/api/sim/batch" && post) {
          const body = await jsonBody(req);
          const slotId = body.slot || body.id || "ios-17-pro";
          const target = slotStates.get(slotId);
          if (!target)
            return errRes(`slot '${slotId}' not found`, 404);
          const rawSteps = Array.isArray(body.steps) ? body.steps : body.commands;
          if (!Array.isArray(rawSteps)) {
            return errRes("steps[] or commands[] array is required.");
          }
          const validatedSteps = [];
          for (const rawStep of rawSteps) {
            const checked = validateSimArgs(rawStep);
            if (!checked.ok)
              return errRes(checked.error);
            validatedSteps.push(checked.args);
          }
          let results = [];
          let frameBase64;
          let nodes;
          let errors;
          let slotState;
          await enqueueSlot(target.slot.id, async (s) => {
            const lane = laneForSlot(s);
            results = await runGroupedSimBatch(validatedSteps, (args, count) => executeSimStep(s, args, {
              skipCapture: true,
              force: Boolean(body.force),
              timeoutMs: simBatchGroupTimeoutMs(count),
              groupedCount: count
            }), () => {
              s.currentRoute = null;
              syncLaneFromSlot(lane, s);
            });
            if (body.capture) {
              if (!isSlotActiveOnLane(s)) {
                await ensureSlotActive(s, { skipCapture: true });
              }
              const cap = await captureSlotState(s, { includeErrors: Boolean(body.includeErrors) });
              if (cap) {
                frameBase64 = cap.png.toString("base64");
                nodes = cap.nodes;
                if (cap.errors !== undefined)
                  errors = cap.errors;
              }
            }
            if (body.includeErrors && errors === undefined) {
              const errStep = await executeSimStep(s, ["get", "errors", "5"], { skipCapture: true });
              errors = errStep.output;
            }
            slotState = serializeSlot(s, false);
          });
          return Response.json({
            ok: results.every((r) => r.ok),
            results,
            ...frameBase64 ? { frameBase64, pngBase64: frameBase64 } : {},
            ...nodes !== undefined ? { nodes } : {},
            ...errors !== undefined ? { errors } : {},
            ...slotState ? { slotState } : {}
          });
        }
        if (p === "/api/sim" && post) {
          const body = await jsonBody(req), checked = validateSimArgs(body.args);
          if (!checked.ok)
            return errRes(checked.error);
          const simArgs = checked.args, targets = body.slots !== undefined ? resolveSlots(body.slots) : slotStates.has(body.id || "ios-17-pro") ? [slotStates.get(body.id || "ios-17-pro")] : [];
          if (!targets.length)
            return errRes(`slot '${String(body.slots ?? body.id)}' not found`, 404);
          const byId = new Map;
          if (simArgs[0] === "get" && simArgs[1] === "errors") {
            await Promise.all(targets.map((st) => enqueueSlot(st.slot.id, async (s) => {
              byId.set(s.slot.id, await executeSimStep(s, simArgs, { skipCapture: true }));
            })));
          } else {
            await runPool(targets, (st) => enqueueSlot(st.slot.id, async (s) => {
              byId.set(s.slot.id, await executeSimStep(s, simArgs, {
                skipCapture: Boolean(body.skipCapture),
                force: Boolean(body.force)
              }));
            }));
          }
          const results = targets.map((t) => byId.get(t.slot.id));
          return Response.json({
            ok: results.every((r) => r.ok),
            results,
            ...results.length === 1 ? results[0] : {}
          });
        }
        if (p === "/api/tunnel/stop" && post) {
          const body = await jsonBody(req), port = Number(body.port);
          if (!Number.isInteger(port) || port < 3000 || port > 9999)
            return errRes(`Invalid tunnel port ${body.port}`);
          const expectedTunnelId = typeof body.tunnelId === "string" && body.tunnelId ? body.tunnelId : undefined;
          const current = tunnels.get(port), ownedByOther = Boolean(expectedTunnelId && current && current.tunnelId !== expectedTunnelId);
          const disconnected = ownedByOther ? false : stopTunnel(port, {
            expectedTunnelId,
            closeReason: `Stopped tunnel for port ${port}`
          }), clearedSlots = [];
          if (body.clearSlots !== false && !ownedByOther) {
            const matching = [...slotStates.values()].filter((st) => st.appTarget === String(port) || (() => {
              try {
                const u = new URL(st.appTarget || "");
                return (u.hostname === "127.0.0.1" || u.hostname === "localhost") && Number(u.port) === port;
              } catch {
                return false;
              }
            })());
            const genById = new Map(matching.map((st) => {
              st.touched = true;
              clearedSlots.push(st.slot.id);
              return [st.slot.id, ++st.loadGen];
            }));
            if (matching.length)
              runPool(matching, (st) => enqueueSlot(st.slot.id, async (s) => {
                if (s.loadGen === genById.get(s.slot.id))
                  await navigateSlot(s, null, null);
              }));
          }
          return Response.json({
            ok: true,
            port,
            disconnected,
            clearedSlots,
            tunnels: [...tunnels.keys()]
          });
        }
        if (p === "/api/stop" && post) {
          setTimeout(() => void handleShutdown(), 50);
          return Response.json({ ok: true });
        }
        return Response.json({
          ok: true,
          service: "disposabl-mobile-simulators",
          apiSim: true,
          batchStopsOnError: true,
          canvasRoute: true,
          slots: SLOTS.map((s) => s.id)
        }, { headers: { "Cache-Control": "no-store" } });
      } finally {
        if (isTrackedOp) {
          activeRequests = Math.max(0, activeRequests - 1);
          lastActivityAt = Date.now();
        }
      }
    },
    websocket: {
      maxPayloadLength: 64 * 1024 * 1024,
      open(ws) {
        try {
          startTunnel(ws.data.port, ws.data.tunnelId, ws);
        } catch (err) {
          ws.send(JSON.stringify({
            type: "error",
            message: err instanceof Error ? err.message : String(err)
          }));
          ws.close(1011, "tunnel bind failed");
        }
      },
      close(ws) {
        stopTunnel(ws.data.port, { expectedWs: ws });
      },
      async message(ws, raw) {
        try {
          const msg = JSON.parse(String(raw));
          if (msg.type === "ping")
            return void ws.send(JSON.stringify({ type: "pong" }));
          if (msg.type === "res" && typeof msg.id === "string") {
            const entry = tunnels.get(ws.data.port), pending = entry?.pending.get(msg.id);
            if (pending) {
              entry.pending.delete(msg.id);
              clearTimeout(pending.timer);
              const h = new Headers;
              for (const [k, v] of Object.entries(msg.headers ?? {}))
                if (!HOP_HEADERS.has(k.toLowerCase()) && typeof v === "string")
                  h.set(k, v);
              pending.resolve(new Response(typeof msg.bodyBase64 === "string" && msg.bodyBase64 ? Buffer.from(msg.bodyBase64, "base64") : null, { status: Number(msg.status ?? 200), headers: h }));
            }
          }
        } catch {}
      }
    }
  });
  console.log(`Disposabl mobile simulator daemon running on http://127.0.0.1:${server.port} (${SLOTS.length} on-demand slots)`);
  if (appTarget) {
    (async () => {
      const appUp = await fetch(/^\d+$/.test(appTarget) ? `http://127.0.0.1:${appTarget}/` : appTarget, { signal: AbortSignal.timeout(1500) }).then((r) => r.status < 500, () => false);
      if (!appUp)
        return;
      await ensureBridgeMeta();
      await runPool([...slotStates.values()], (st) => enqueueSlot(st.slot.id, async (s) => {
        if (!s.touched)
          await navigateSlot(s, appTarget, appName);
      }));
    })();
  }
}
if (import.meta.main) {
  const rawArgv = process.argv.slice(2), first = rawArgv[0];
  const CLI_SUBS = new Set([
    "status",
    "load",
    "clear",
    "capture",
    "record",
    "stop",
    "canvas-route",
    "help",
    "-h",
    "--help"
  ]);
  const isCli = Boolean(first && first !== "serve" && (CLI_SUBS.has(first) || SLOT_IDS.has(first) || SIM_VERBS.has(first) || /^--slots?(=|$)/.test(first) || SERVER_FLAGS.has(first) && rawArgv.some((t) => CLI_SUBS.has(t) || SLOT_IDS.has(t) || SIM_VERBS.has(t))));
  if (isCli)
    await runLocalCli(rawArgv);
  else
    startCanvasServer(rawArgv);
}
export {
  CanvasHandoffStore,
  LARGE_VIEWPORT_AREA_PX,
  MAX_LIVE_SIMS,
  POSTURES,
  ROUTE_INVALIDATING_VERBS,
  SESSION_INVALIDATING_VERBS,
  SIM_VERBS,
  SLOTS,
  SLOT_IDS,
  SUSPICIOUS_TINY_FRAME_BYTES,
  TENANT_MOUNT_PROBE_EXPR,
  THEME_INVALIDATING_VERBS,
  applyCanvasAuthHandoff,
  applySimCacheUpdates,
  attachBrowserExitCleanup,
  attachChildExitCleanup,
  buildCanvasAuthPollExpr,
  buildCanvasAuthStartExpr,
  buildChromiumLaunchArgs,
  buildNativeHostOpenArgs,
  buildTargetUrl,
  captureDisplayClip,
  captureSlotWithPeachState,
  captureValidatedFrame,
  closeRemoteCdpBrowser,
  detectLinuxNativeHost,
  executeInPlaceLaneSwitch,
  filterBenignRuntimeErrors,
  formatCaptureFileEntry,
  formatMjpegChunk,
  formatPeachStateErrors,
  groupSimCommands,
  hasThemeFlag,
  isFrameAspectRatioMatch,
  isLoopbackAddress,
  isPngBuffer,
  isSoleThemeSetting,
  isSuspiciouslyTinyFrame,
  laneIdForSlot,
  parsePeachDoChainResult,
  parsePeachStateJson,
  parseThemeArg,
  peachTreeToCanvasNodes,
  planLaneActivation,
  poolConcurrency,
  probeDisplayHost,
  pushMjpegChunk,
  readPngDimensions,
  resetSharedLaneOnExplicitLoad,
  resolveDaemonChromiumBinary,
  resolveLocalDevPort,
  resolveNativeHostLocalDevPort,
  resolveSlotSelection,
  runGroupedSimBatch,
  selectEvictionVictims,
  shouldSkipThemeSetting,
  shouldUseLinuxNativeHost,
  simBatchGroupTimeoutMs,
  validateSimArgs,
  viewportForSlot,
  waitForDisplayReady,
  waitForTenantAppMount
};
