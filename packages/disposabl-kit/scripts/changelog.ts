import { existsSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeChangelogGenerated } from "./changelog-build";

export const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));

export function syncChangelog(rootDir = repoRoot) {
  return writeChangelogGenerated(rootDir);
}

export function watchChangelog(rootDir = repoRoot): () => void {
  const dir = join(rootDir, ".changelog");
  const gitHead = join(rootDir, ".git", "HEAD");
  const watchers: FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        writeChangelogGenerated(rootDir);
      } catch (error) {
        console.error(error);
      }
    }, 50);
  };

  let changelogDirWatched = false;
  const attachDir = () => {
    if (changelogDirWatched || !existsSync(dir)) return;
    try {
      watchers.push(
        watch(dir, (_, name) => {
          if (!name || name.endsWith(".md")) schedule();
        }),
      );
      changelogDirWatched = true;
    } catch {
      // Directory may be created or removed mid-edit.
    }
  };

  try {
    watchers.push(
      watch(rootDir, (_, name) => {
        if (name === ".changelog") {
          attachDir();
          schedule();
        } else if (name === "CHANGELOG.md" || name === "disposabl.json") {
          schedule();
        }
      }),
    );
  } catch {
    // Ignore watcher errors on read-only environments.
  }

  if (existsSync(gitHead)) {
    try {
      watchers.push(watch(gitHead, () => schedule()));
    } catch {
      // Ignore git HEAD watch failures.
    }
  }

  attachDir();

  return () => {
    clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
  };
}

if (import.meta.main) {
  syncChangelog();
  if (process.argv.includes("--watch")) {
    const stop = watchChangelog();
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.on(signal, () => {
        stop();
        process.exit(0);
      });
    }
  }
}
