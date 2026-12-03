import { basename } from "node:path";

const [sandbox, directory, ...files] = process.argv.slice(2);
const key = process.env.BOAT_FIXTURE_UPLOAD_API_KEY || process.env.BOAT_API_KEY;
if (!sandbox || !/^bx_[a-z0-9]{8}$/.test(sandbox) || !directory || !key || files.length === 0) {
  throw new Error("Provide a Boat sandbox, a remote directory, fixture paths, and a Boat upload key.");
}

await Promise.all(files.map(async path => {
  const name = basename(path);
  const response = await fetch(`https://boat.dev/api/v1/sandboxes/${sandbox}/files/upload-url`, {
    method: "POST",
    redirect: "error",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ path: `${directory}/${name}`, ttlSeconds: 600 }),
    signal: AbortSignal.timeout(15_000),
  });
  const result = await response.json().catch(() => null) as { url?: string; method?: string } | null;
  const target = result?.url ? URL.parse(result.url) : null;
  if (!response.ok || result?.method !== "PUT" || target?.protocol !== "https:" || !target.hostname.endsWith(".boat.dev")) {
    throw new Error(`Boat did not issue a signed upload URL for ${name} (HTTP ${response.status}).`);
  }

  const upload = await fetch(target, {
    method: "PUT",
    body: Bun.file(path),
    redirect: "error",
    signal: AbortSignal.timeout(480_000),
  }).catch(() => null);
  if (!upload?.ok) throw new Error(`Boat could not upload ${name} (${upload?.status ?? "connection failed"}).`);
  console.log(`Uploaded ${name}`);
}));
