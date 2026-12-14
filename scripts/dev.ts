// Bun watches the manifest. One handles hot reload for the app itself.
import "../disposabl.json";
import { syncChangelog, watchChangelog } from "../packages/disposabl-kit/scripts/changelog";

syncChangelog();
const stopChangelogWatch = watchChangelog();

const dev = Bun.spawn(["one", "dev", ...Bun.argv.slice(2)], {
  stdio: ["inherit", "inherit", "inherit"],
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => dev.kill(signal));
}
const code = await dev.exited;
stopChangelogWatch();
process.exit(code);
