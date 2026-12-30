// Bun watches the manifest. One handles hot reload (including CHANGELOG.md via watchFile).
import { existsSync, realpathSync } from "node:fs";
import net from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mergeEnvWithFallback, seedWorktreeConvexEnv } from "@disposabl/kit/scripts/worktree-env";
import "../disposabl.json";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const seededWorktreeEnv = seedWorktreeConvexEnv(repoRoot);

// Trigger a throttled (every 6h), non-blocking background One CLI upgrade check.
try {
  const bg = Bun.spawn(
    [`${import.meta.dir}/../node_modules/.bin/disposabl-kit`, "install-one", "--background"],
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
    const c = Bun.spawn(cmd, { stdio: ["ignore", "ignore", "ignore"], detached: true });
    c.unref();
  } catch {
    /* ignore headless */
  }
}

async function waitForReady(url: string, isAlive: () => boolean): Promise<boolean> {
  const deadline = Date.now() + 90_000;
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

const dev = Bun.spawn(oneArgs, {
  stdio: ["inherit", "inherit", "inherit"],
  env: { ...mergeEnvWithFallback(seededWorktreeEnv, process.env), BROWSER: "none" },
});
let devExited = false;
let shuttingDown = false;
void dev.exited.then(() => {
  devExited = true;
});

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
  if (!(await waitForReady(webUrl, () => !devExited && !shuttingDown))) {
    if (!devExited && !shuttingDown && !noCanvas) {
      console.warn(
        `[dev] Timed out waiting for ${webUrl}; skipped Canvas launch — run \`disposabl canvas --dev-port ${devPort}\` once ready.`,
      );
    }
    return;
  }
  if (shuttingDown || devExited) return;
  if (!noOpen) openBrowserTab(webUrl);
  if (noCanvas || !canvasEntry || devExited || shuttingDown) return;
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
  shutdownPromise = (async () => {
    const isSigint = signal === "SIGINT";
    // On terminal Ctrl+C / process-group SIGINT both `one dev` and Canvas already
    // receive SIGINT directly; re-sending SIGINT kills Canvas before `board.close()`
    // finishes. Let them handle SIGINT first, then escalate to SIGTERM/SIGKILL only
    // if still running after the grace window (e.g. direct `kill -INT <pid>`).
    if (!isSigint) {
      try {
        dev.kill(signal);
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
    if (isSigint) {
      const waitGrace = (proc: ReturnType<typeof Bun.spawn>) =>
        proc.exitCode === null
          ? Promise.race([proc.exited, new Promise((r) => setTimeout(r, 3500))])
          : Promise.resolve();
      await Promise.all([waitGrace(dev), canvasProc ? waitGrace(canvasProc) : Promise.resolve()]);
      if (dev.exitCode === null) {
        try {
          dev.kill("SIGTERM");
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
        await Promise.race([canvasProc.exited, new Promise((r) => setTimeout(r, 2000))]);
      }
    } else if (canvasProc) {
      await Promise.race([canvasProc.exited, new Promise((r) => setTimeout(r, 3500))]);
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
const code = await dev.exited;
await shutdown("SIGTERM");
process.exit(code);
