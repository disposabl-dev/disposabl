import { watch } from "node:fs";
import { rename } from "node:fs/promises";
import { join } from "node:path";

const backend = new URL("../../backend/", import.meta.url).pathname;
const convex = join(backend, "convex");
const output = join(backend, "platforms.generated.ts");

async function generate() {
  const modules = [...new Bun.Glob("**/internal.ts").scanSync(convex)].sort();
  const imports = modules.map((file, index) =>
    `import * as module${index} from "./convex/${file.slice(0, -3)}";`);
  const entries = modules.map((file, index) =>
    `  ${JSON.stringify(file.slice(0, -3))}: module${index},`);
  const source = [...imports, "", "export default {", ...entries, "};", ""].join("\n");
  const current = Bun.file(output);
  if (await current.exists() && await current.text() === source) return;
  const temporary = `${output}.${process.pid}.tmp`;
  await Bun.write(temporary, source);
  await rename(temporary, output);
}

await generate();

if (process.argv[2] === "--dev") {
  let pending = Promise.resolve();
  const watcher = watch(convex, { recursive: true }, (_, path) => {
    if (path === "_generated/api.ts" || path?.endsWith("/internal.ts") || !path?.includes(".")) {
      pending = pending.then(generate).catch(console.error);
    }
  });
  const child = Bun.spawn(["bunx", "convex", "dev", ...process.argv.slice(3)], {
    cwd: backend, stdin: "inherit", stdout: "inherit", stderr: "inherit",
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
  process.exitCode = await child.exited;
  watcher.close();
  await pending;
}
