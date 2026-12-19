// Bun watches the manifest. One handles hot reload (including CHANGELOG.md via watchFile).
import "../disposabl.json";

const dev = Bun.spawn(["one", "dev", ...Bun.argv.slice(2)], {
  stdio: ["inherit", "inherit", "inherit"],
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => dev.kill(signal));
}
process.exit(await dev.exited);
