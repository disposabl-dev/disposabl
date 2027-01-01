// One handles hot reload (including CHANGELOG.md via watchFile).
// Watch disposabl.json directly (instead of `bun --watch`) so manifest edits
// restart only `one dev` on the same port while keeping Disposabl Canvas alive.
import {
  existsSync,
  readFileSync,
  realpathSync,
  watch,
  type FSWatcher,
} from "node:fs";
import net from "node:net";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error `@disposabl/kit/canvas/store` ships as ESM `.mjs` without `.d.ts`.
import { readInstance, resolveCanvasPaths } from "@disposabl/kit/canvas/store";
import {
  mergeEnvWithFallback,
  seedWorktreeConvexEnv,
} from "@disposabl/kit/scripts/worktree-env";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const seededWorktreeEnv = seedWorktreeConvexEnv(repoRoot);

// Trigger a throttled (every 6h), non-blocking background One CLI upgrade check.
try {
  const bg = Bun.spawn(
    [
      `${import.meta.dir}/../node_modules/.bin/disposabl-kit`,
      "install-one",
      "--background",
    ],
    {
      stdio: ["ignore", "ignore", "ignore"],
      detached: true,
    },
  );
  bg.unref();
} catch {
  // Ignore best-effort upgrade check errors.
}

const argv = Bun.argv.slice(2);
const noCanvas = argv.includes("--no-canvas");
const noOpen = Boolean(process.env.CI) || argv.includes("--no-open");

function findExplicitPort(args: string[]): number | null {
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === "--port" || args[i] === "-p") && args[i + 1]) {
      const p = Number(args[i + 1]);
      if (Number.isInteger(p) && p > 0) return p;
    }
    const eq = /^--port=(\d+)$/.exec(args[i] ?? "");
    if (eq) return Number(eq[1]);
  }
  return null;
}

async function pickFreePort(preferred: number): Promise<number> {
  const tryPort = (port: number) =>
    new Promise<number | null>((resolve) => {
      const srv = net.createServer();
      srv.unref();
      srv.once("error", () => resolve(null));
      srv.listen(port, "127.0.0.1", () => {
        const addr = srv.address();
        const chosen = typeof addr === "object" && addr ? addr.port : port;
        srv.close(() => resolve(chosen));
      });
    });
  for (let i = 0; i < 20; i++) {
    const p = await tryPort(preferred + i);
    if (p) return p;
  }
  return (await tryPort(0)) ?? preferred;
}

function openBrowserTab(url: string) {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return;
  try {
    const cmd =
      process.platform === "darwin"
        ? ["open", u.href]
        : process.platform === "win32"
          ? ["rundll32.exe", "url.dll,FileProtocolHandler", u.href]
          : ["xdg-open", u.href];
    const c = Bun.spawn(cmd, {
      stdio: ["ignore", "ignore", "ignore"],
      detached: true,
    });
    c.unref();
  } catch {
    /* ignore headless */
  }
}

async function waitForReady(
  url: string,
  isAlive: () => boolean,
  timeoutMs = 90_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && isAlive()) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(1000) });
      return true;
    } catch {
      /* waiting */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

const explicitPort = findExplicitPort(argv);
const devPort = explicitPort ?? (await pickFreePort(3000));
const oneArgs = [
  "one",
  "dev",
  ...(explicitPort ? [] : ["--port", String(devPort)]),
  ...argv.filter((a) => a !== "--no-canvas" && a !== "--no-open"),
];

const spawnDev = () =>
  Bun.spawn(oneArgs, {
    stdio: ["inherit", "inherit", "inherit"],
    env: {
      ...mergeEnvWithFallback(seededWorktreeEnv, process.env),
      BROWSER: "none",
    },
  });

let dev = spawnDev();
let devStopped = false;
let shuttingDown = false;
const shutdownAbort = new AbortController();

// Capture Canvas paths once at startup so manifest edits (even renaming `name`)
// still locate the running Canvas board's instance.json and auth token.
let canvasPaths: { instancePath: string; tokenPath: string } | null = null;
try {
  canvasPaths = resolveCanvasPaths(undefined, process.cwd());
} catch {
  canvasPaths = null;
}

async function triggerCanvasResync(): Promise<void> {
  if (shuttingDown || devStopped || noCanvas || !canvasPaths) return;
  const inst = readInstance(canvasPaths) as {
    url?: string;
    devPort?: number | null;
    devUrl?: string | null;
    authToken?: string;
  } | null;
  if (!inst?.url) return;
  if (inst.devUrl || (inst.devPort != null && inst.devPort !== devPort)) return;
  let token = typeof inst.authToken === "string" ? inst.authToken.trim() : "";
  if (!token && existsSync(canvasPaths.tokenPath)) {
    try {
      token = readFileSync(canvasPaths.tokenPath, "utf8").trim();
    } catch {
      /* ignore */
    }
  }
  try {
    await fetch(`${inst.url.replace(/\/+$/, "")}/api/sync`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { "X-Canvas-Token": token } : {}),
      },
      body: JSON.stringify({ all: true, background: true }),
      signal: AbortSignal.any([
        AbortSignal.timeout(3000),
        shutdownAbort.signal,
      ]),
    });
  } catch {
    /* best-effort: Canvas may not be up yet or shutting down */
  }
}

const manifestPath = join(repoRoot, "disposabl.json");
function readValidManifest(): string | null {
  try {
    const raw = readFileSync(manifestPath, "utf8");
    JSON.parse(raw);
    return raw;
  } catch {
    return null;
  }
}

async function stopProcGracefully(
  proc: ReturnType<typeof Bun.spawn>,
  graceMs = 3500,
): Promise<void> {
  if (proc.exitCode !== null) return;
  try {
    proc.kill("SIGTERM");
  } catch {
    /* ignore */
  }
  await Promise.race([proc.exited, new Promise((r) => setTimeout(r, graceMs))]);
  if (proc.exitCode === null) {
    try {
      proc.kill("SIGKILL");
    } catch {
      /* ignore */
    }
    await Promise.race([proc.exited, new Promise((r) => setTimeout(r, 1500))]);
  }
}

let lastManifestRaw = readValidManifest();
let manifestDebounce: ReturnType<typeof setTimeout> | null = null;
let restartPromise: Promise<void> | null = null;
let restartPending = false;
let restartingDev = false;
let manifestWatcher: FSWatcher | null = null;

function restartDev(): Promise<void> {
  if (shuttingDown || devStopped) return Promise.resolve();
  if (restartPromise) {
    restartPending = true;
    return restartPromise;
  }
  restartingDev = true;
  restartPromise = (async () => {
    // Yield one microtask so `restartPromise` is always assigned before `finally` runs,
    // even if an early return happens before any other `await`.
    await Promise.resolve();
    let needsSync = false;
    try {
      do {
        restartPending = false;
        if (shuttingDown || devStopped) return;
        const nextRaw = readValidManifest();
        if (nextRaw !== null && nextRaw !== lastManifestRaw) {
          lastManifestRaw = nextRaw;

          const prevDev = dev;
          await stopProcGracefully(prevDev);
          if (shuttingDown || devStopped) return;

          const nextDev = spawnDev();
          dev = nextDev;
          if (shuttingDown || devStopped) {
            await stopProcGracefully(nextDev, 1500);
            return;
          }
          needsSync = true;
        } else if (!needsSync) {
          return;
        }

        const targetDev = dev;
        const ready = await waitForReady(
          `http://127.0.0.1:${devPort}`,
          () =>
            !shuttingDown &&
            !devStopped &&
            !restartPending &&
            dev === targetDev &&
            targetDev.exitCode === null,
          15_000,
        );
        const latestRaw = readValidManifest();
        if (latestRaw !== null && latestRaw !== lastManifestRaw) {
          restartPending = true;
        } else if (!restartPending) {
          needsSync = false;
          if (ready && !shuttingDown && !devStopped) {
            await triggerCanvasResync();
          }
        }
      } while ((restartPending || needsSync) && !shuttingDown && !devStopped);
    } finally {
      restartingDev = false;
      restartPromise = null;
    }
  })();
  return restartPromise;
}

function scheduleManifestRestart() {
  if (shuttingDown || devStopped) return;
  if (manifestDebounce) clearTimeout(manifestDebounce);
  manifestDebounce = setTimeout(() => {
    manifestDebounce = null;
    if (shuttingDown || devStopped) return;
    const nextRaw = readValidManifest();
    if (nextRaw === null || nextRaw === lastManifestRaw) return;
    void restartDev();
  }, 250);
  manifestDebounce.unref?.();
}

try {
  // Watch the parent directory non-recursively so atomic-rename saves never orphan the watcher.
  manifestWatcher = watch(repoRoot, { recursive: false }, (_event, file) => {
    if (shuttingDown) return;
    if (file && basename(String(file)) !== "disposabl.json") return;
    scheduleManifestRestart();
  });
  manifestWatcher.on("error", () => {
    /* ignore watcher errors */
  });
} catch {
  /* ignore unsupported fs.watch */
}

let canvasProc: ReturnType<typeof Bun.spawn> | null = null;
const rawCanvasEntry = [
  join(repoRoot, "packages", "disposabl-kit", "canvas", "index.mjs"),
  join(repoRoot, "node_modules", "@disposabl", "kit", "canvas", "index.mjs"),
].find((p) => existsSync(p));
const canvasEntry = rawCanvasEntry
  ? (() => {
      try {
        return realpathSync(rawCanvasEntry);
      } catch {
        return rawCanvasEntry;
      }
    })()
  : undefined;

// Wait for the website dev server, then open 2 tabs (Website + Disposabl Canvas)
void (async () => {
  const webUrl = `http://127.0.0.1:${devPort}`;
  if (!(await waitForReady(webUrl, () => !devStopped && !shuttingDown))) {
    if (!devStopped && !shuttingDown && !noCanvas) {
      console.warn(
        `[dev] Timed out waiting for ${webUrl}; skipped Canvas launch — run \`disposabl canvas --dev-port ${devPort}\` once ready.`,
      );
    }
    return;
  }
  if (shuttingDown || devStopped) return;
  if (!noOpen) openBrowserTab(webUrl);
  if (noCanvas || !canvasEntry || devStopped || shuttingDown) return;
  const spawned = Bun.spawn(
    [
      process.execPath,
      canvasEntry,
      "open",
      "--dev-port",
      String(devPort),
      ...(noOpen ? ["--no-open"] : []),
    ],
    {
      cwd: process.cwd(),
      env: mergeEnvWithFallback(seededWorktreeEnv, process.env),
      stdio: ["ignore", "inherit", "inherit"],
    },
  );
  if (shuttingDown) {
    try {
      spawned.kill("SIGTERM");
    } catch {
      /* ignore */
    }
    return;
  }
  canvasProc = spawned;
})();

let shutdownPromise: Promise<void> | null = null;
function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shutdownPromise) return shutdownPromise;
  shuttingDown = true;
  shutdownAbort.abort();
  if (manifestDebounce) {
    clearTimeout(manifestDebounce);
    manifestDebounce = null;
  }
  if (manifestWatcher) {
    try {
      manifestWatcher.close();
    } catch {
      /* ignore */
    }
    manifestWatcher = null;
  }
  shutdownPromise = (async () => {
    const isSigint = signal === "SIGINT";
    const initialDev = dev;
    // On terminal Ctrl+C / process-group SIGINT both `one dev` and Canvas already
    // receive SIGINT directly; re-sending SIGINT kills Canvas before `board.close()`
    // finishes. Let them handle SIGINT first, then escalate to SIGTERM/SIGKILL only
    // if still running after the grace window (e.g. direct `kill -INT <pid>`).
    if (!isSigint) {
      try {
        initialDev.kill(signal);
      } catch {
        /* ignore */
      }
      if (canvasProc) {
        try {
          canvasProc.kill(signal);
        } catch {
          /* ignore */
        }
      }
    }
    if (restartPromise) {
      await restartPromise.catch(() => {});
    }
    if (isSigint) {
      const waitGrace = (proc: ReturnType<typeof Bun.spawn>) =>
        proc.exitCode === null
          ? Promise.race([proc.exited, new Promise((r) => setTimeout(r, 3500))])
          : Promise.resolve();
      await Promise.all([
        waitGrace(dev),
        canvasProc ? waitGrace(canvasProc) : Promise.resolve(),
      ]);
      if (dev.exitCode === null) {
        try {
          dev.kill("SIGTERM");
        } catch {
          /* ignore */
        }
        await Promise.race([
          dev.exited,
          new Promise((r) => setTimeout(r, 1500)),
        ]);
      }
      if (dev.exitCode === null) {
        try {
          dev.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }
      if (canvasProc && canvasProc.exitCode === null) {
        try {
          canvasProc.kill("SIGTERM");
        } catch {
          /* ignore */
        }
        await Promise.race([
          canvasProc.exited,
          new Promise((r) => setTimeout(r, 2000)),
        ]);
      }
    } else {
      const waits: Promise<unknown>[] = [];
      if (dev.exitCode === null) {
        if (dev !== initialDev) {
          try {
            dev.kill(signal);
          } catch {
            /* ignore */
          }
        }
        waits.push(
          Promise.race([dev.exited, new Promise((r) => setTimeout(r, 3500))]),
        );
      }
      if (canvasProc && canvasProc.exitCode === null) {
        waits.push(
          Promise.race([
            canvasProc.exited,
            new Promise((r) => setTimeout(r, 3500)),
          ]),
        );
      }
      if (waits.length) await Promise.all(waits);
      if (dev.exitCode === null) {
        try {
          dev.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }
    }
    if (canvasProc && canvasProc.exitCode === null) {
      try {
        canvasProc.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    }
  })();
  return shutdownPromise;
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => void shutdown(signal));
}

let exitCode = 0;
while (!shuttingDown) {
  const currentDev = dev;
  const code = await currentDev.exited;
  if (shuttingDown) {
    exitCode = code;
    break;
  }
  if (restartingDev || restartPromise) {
    if (restartPromise) await restartPromise;
    if (shuttingDown) break;
    if (dev !== currentDev) continue;
  } else if (dev !== currentDev) {
    continue;
  }
  exitCode = code;
  break;
}
devStopped = true;
await shutdown("SIGTERM");
process.exit(exitCode);
