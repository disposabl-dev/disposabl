"use node";

import { ConvexError } from "convex/values";
import { env } from "../../_generated/server";
import {
  CubicleClient,
  cubicleBoxName,
  cubicleTemplateBoxName,
  cubicleBoxRef,
  cubicleError,
  isIncompatibleMemoryError,
  CUBICLE_DEFAULT_API_URL,
  type CubicleBox,
  type CubicleBoxSize,
  type CubicleBaseImage,
  type CubicleBoxState,
} from "../../agent/cubicleClient";
import { buildBackgroundToolchainSyncCommand } from "../../agent/toolchainSync";
import { runViaSsh } from "./ssh";
import {
  SANDBOX_SNAPSHOT,
  SANDBOX_TYPE,
  sandboxRefFor,
  clampTimeoutSeconds,
  wrapShellCommand,
  shellSingleQuote,
  type SandboxRef,
  type SandboxExecResult,
  type SandboxHostedPort,
} from "./sandboxCommon";

const CUBICLE_DEFAULT_IDLE_SECONDS = 3600;

const CUBICLE_PEACH_KEY_FILE = "/dev/shm/.peach-init.key";
const CUBICLE_SETUP_SCRIPT_URL =
  "https://raw.githubusercontent.com/disposabl-dev/disposabl/main/scripts/sandbox/setup-disposabl-sandbox.sh";
const CUBICLE_PEACH_CANVAS_URL =
  "https://raw.githubusercontent.com/disposabl-dev/disposabl/main/scripts/peach-canvas.ts";
const CUBICLE_RUNNING_STATES = new Set<CubicleBoxState>(["running"]);
const TEMPLATE_CLEANUP_LABELS: Record<string, null> = {
  role: null,
  template: null,
  snapshot: null,
  one_version: null,
  peach_cli: null,
  peach_runtime: null,
  sync_version: null,
  setup_sha: null,
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function getCubicleClient(): CubicleClient {
  const apiKey = env.CUBICLE_API_KEY?.trim() ?? "";
  if (!apiKey) {
    throw new ConvexError("CUBICLE_API_KEY is required when DISPOSABL_SANDBOX_PROVIDER=cubicle.");
  }
  return new CubicleClient({
    apiKey,
    apiUrl: env.CUBICLE_API_URL?.trim() || CUBICLE_DEFAULT_API_URL,
    org: env.CUBICLE_ORG?.trim() || undefined,
  });
}

function getCubicleSize(): CubicleBoxSize {
  const raw = env.CUBICLE_SANDBOX_SIZE?.trim().toLowerCase() || SANDBOX_TYPE;
  if (raw === "small" || raw === "default" || raw === "large" || raw === "xlarge") return raw;
  throw new ConvexError(
    `Invalid CUBICLE_SANDBOX_SIZE "${raw}". Expected small, default, large, or xlarge.`,
  );
}

function getCubicleBaseImage(): CubicleBaseImage {
  const raw = env.CUBICLE_BASE_IMAGE?.trim().toLowerCase() || "ubuntu-ci";
  if (
    raw === "debian-desktop" ||
    raw === "debian-cloud" ||
    raw === "omarchy-desktop" ||
    raw === "ubuntu-ci"
  ) {
    return raw;
  }
  throw new ConvexError(
    `Invalid CUBICLE_BASE_IMAGE "${raw}". Expected debian-desktop, debian-cloud, omarchy-desktop, or ubuntu-ci.`,
  );
}

function shouldFallbackFromForkError(err: unknown): boolean {
  const c = cubicleError(err);
  if (!c) return false;
  if (c.status === 404 || c.status === 503) return true;
  if (c.status === 409 && c.reason === "box_busy") return true;
  if (c.status === 403 && c.code === "plan_required") return true;
  return false;
}

export const cubicleRef = sandboxRefFor;
const boxName = (ref: SandboxRef) => cubicleBoxName(ref.ownerId, ref.key);
export async function getCubicle(ref: SandboxRef) {
  const box = await getCubicleClient().getBox(cubicleBoxRef(boxName(ref), env.CUBICLE_ORG));
  if (box && box.labels.owner !== ref.ownerId) throw new ConvexError("Unexpected Cubicle owner.");
  return box;
}
export async function createCubicle(ref: SandboxRef) {
  const client = getCubicleClient();
  const name = boxName(ref);
  const template = cubicleBoxRef(cubicleTemplateBoxName(SANDBOX_SNAPSHOT), env.CUBICLE_ORG);
  const params = { name, pauseOnIdleSeconds: CUBICLE_DEFAULT_IDLE_SECONDS, wait: true };
  const labels = { app: "disposabl", owner: ref.ownerId };
  let includeMemory = true;
  for (let attempt = 0; ; attempt++) {
    try {
      return await client.forkBox(template, {
        ...params,
        labels: { ...TEMPLATE_CLEANUP_LABELS, ...labels },
        includeMemory,
      });
    } catch (error) {
      if (cubicleError(error)?.reason === "name_taken") {
        const existing = await getCubicle(ref);
        if (existing) return existing;
      }
      if (includeMemory && isIncompatibleMemoryError(error)) {
        includeMemory = false;
        continue;
      }
      if (cubicleError(error)?.reason === "box_busy" && attempt < 2) {
        await sleep(1500);
        continue;
      }
      if (!shouldFallbackFromForkError(error)) throw error;
      const box = await client.createBox({
        ...params,
        labels,
        size: getCubicleSize(),
        baseImage: getCubicleBaseImage(),
      });
      try {
        await bootstrapFreshBaseBox(client, box.id);
      } catch (err) {
        await client.deleteBox(box.id).catch(() => {});
        throw err;
      }
      return box;
    }
  }
}
export async function resumeCubicle(boxId: string) {
  const client = getCubicleClient();
  try {
    return await client.startBox(boxId, { wait: true });
  } catch (error) {
    if (!isIncompatibleMemoryError(error)) throw error;
    await client.pauseBox(boxId, { includeMemory: false, wait: true });
    return client.startBox(boxId, { wait: true });
  }
}

async function bootstrapFreshBaseBox(client: CubicleClient, boxId: string): Promise<void> {
  const cmd = [
    "set -euo pipefail",
    `TMP_SETUP="$(mktemp /tmp/setup-disposabl.XXXXXX)"`,
    `trap 'rm -f "$TMP_SETUP"' EXIT`,
    `curl -fsSL --retry 2 --connect-timeout 15 '${CUBICLE_SETUP_SCRIPT_URL}' -o "$TMP_SETUP"`,
    `chmod 0755 "$TMP_SETUP"`,
    `sudo env SANDBOX_USER=cubicle PEACH_CANVAS_URL='${CUBICLE_PEACH_CANVAS_URL}' bash "$TMP_SETUP"`,
  ].join("\n");
  const res = await client.execCommand(boxId, { argv: ["bash", "-lc", cmd], timeoutSeconds: 480 });
  if (res.exitCode !== 0 || res.timedOut) {
    throw new Error(
      `Cubicle base-image bootstrap failed (exit=${res.exitCode}, timedOut=${res.timedOut}): ${(res.stderr || res.stdout).slice(-600)}`,
    );
  }
}

async function runBootstrapAndToolchainSync(
  client: CubicleClient,
  boxId: string,
  opts: { peachKey?: string; bootstrapBridge: boolean },
): Promise<void> {
  const key = opts.peachKey?.trim() || "";
  if (key) {
    await client.writeFile(boxId, CUBICLE_PEACH_KEY_FILE, key, "utf8");
  }
  const cmds = [
    ...(key
      ? [`trap 'rm -f ${CUBICLE_PEACH_KEY_FILE}' EXIT`, `chmod 0600 ${CUBICLE_PEACH_KEY_FILE}`]
      : []),
    ...(key && opts.bootstrapBridge
      ? [
          `if [ -x /usr/local/sbin/peach-bridge-bootstrap ]; then sudo /usr/local/sbin/peach-bridge-bootstrap < ${CUBICLE_PEACH_KEY_FILE}; fi`,
        ]
      : []),
    buildBackgroundToolchainSyncCommand(
      undefined,
      key ? { keySourceFile: CUBICLE_PEACH_KEY_FILE } : undefined,
    ),
  ];
  await client.execCommand(boxId, {
    argv: ["bash", "-lc", cmds.join("\n")],
    timeoutSeconds: opts.bootstrapBridge ? 25 : 15,
  });
}

export async function ensureCubicle(ref: SandboxRef, halted: () => Promise<boolean>) {
  const client = getCubicleClient();
  const existing = await getCubicle(ref);
  let box = existing ?? (await createCubicle(ref));
  if (box.labels.owner !== ref.ownerId) throw new ConvexError("Unexpected Cubicle owner.");
  if (box.state === "paused") box = await resumeCubicle(box.id);
  if (box.state !== "running") {
    const ready = await client.waitForBoxState(box.id, CUBICLE_RUNNING_STATES, { halted });
    if (!ready || ready.state !== "running") throw new ConvexError("Cubicle could not start.");
    box = ready;
  }
  if (existing?.state !== "running") {
    await runBootstrapAndToolchainSync(client, box.id, {
      peachKey: env.PEACH_API_KEY?.trim(),
      bootstrapBridge: true,
    });
  }
  return box;
}

export async function execCubicle(
  box: CubicleBox,
  params: {
    command: string;
    env: Record<string, string>;
    cwd?: string;
    pty?: boolean;
    transport?: "exec" | "ssh";
    timeoutSeconds?: number;
    signal: AbortSignal;
  },
): Promise<SandboxExecResult> {
  const timeoutSeconds = clampTimeoutSeconds(params.timeoutSeconds);
  const command = wrapShellCommand(params.command, params);
  if (params.transport === "ssh") {
    if (!box.ssh.host) throw new ConvexError("SSH is not enabled for this box.");
    const exports = Object.entries(params.env)
      .map(([k, v]) => `export ${k}=${shellSingleQuote(v)}`)
      .join("\n");
    return runViaSsh({
      sshHost: box.ssh.host,
      sshUser: box.ssh.user,
      sshHostKey: box.ssh.hostKey ?? undefined,
      timeoutSeconds,
      signal: params.signal,
      command: exports + "\n" + command,
    });
  }
  return getCubicleClient().execCommand(box.id, {
    argv: ["bash", "-lc", command],
    env: params.env,
    timeoutSeconds,
  });
}

export async function stopCubicle(ref: SandboxRef) {
  const box = await getCubicle(ref);
  if (!box || box.state === "paused") return;
  await getCubicleClient().pauseBox(box.id, { includeMemory: true, wait: true });
}

// Use the provider ID returned by ensureCubicle. No second box or preview-token store.
export function readCubicleFile(box: CubicleBox, path: string, encoding: "utf8" | "base64" = "utf8") {
  return getCubicleClient().readFile(box.id, path, encoding);
}
export function writeCubicleFile(
  box: CubicleBox,
  path: string,
  content: string,
  encoding: "utf8" | "base64" = "utf8",
) {
  return getCubicleClient().writeFile(box.id, path, content, encoding);
}
export function updateCubicleTtl(box: CubicleBox, ttlSeconds: number) {
  return getCubicleClient().updateBox(box.id, { pauseOnIdleSeconds: ttlSeconds });
}
export function destroyCubicle(box: CubicleBox) {
  return getCubicleClient().deleteBox(box.id, { wait: true });
}
export async function hostCubiclePort(box: CubicleBox, port: number): Promise<SandboxHostedPort> {
  const { url, browserUrl, token } = await getCubicleClient().createPreview(box.id, { port });
  return { url, browserUrl, token, authMode: "cubicle_token", provider: "cubicle", reused: false };
}
