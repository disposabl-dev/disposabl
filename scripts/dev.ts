// Bun watches the manifest. One handles hot reload (including CHANGELOG.md via watchFile).
import "../disposabl.json";

// Trigger a throttled (every 6h), non-blocking background One CLI upgrade check.
try {
  const bg = Bun.spawn([process.execPath, `${import.meta.dir}/install-one.ts`, "--background"], {
    stdio: ["ignore", "ignore", "ignore"],
    detached: true,
  });
  bg.unref();
} catch {
  // Ignore best-effort upgrade check errors.
}

const dev = Bun.spawn(["one", "dev", ...Bun.argv.slice(2)], {
  stdio: ["inherit", "inherit", "inherit"],
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => dev.kill(signal));
}
process.exit(await dev.exited);
