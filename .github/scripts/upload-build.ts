const [path, name, site] = process.argv.slice(2);
const file = Bun.file(path);
if (!file.size || !/^https:\/\/[a-z0-9-]+\.convex\.site$/.test(site ?? "")) {
  throw new Error("Build file or Convex site missing");
}
const request = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL!);
request.searchParams.set("audience", site);
const oidc = await fetch(request, {
  headers: { Authorization: `Bearer ${process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
});
if (!oidc.ok) throw new Error(`GitHub OIDC failed (${oidc.status})`);
const auth = await oidc.json() as { value: string };
const response = await fetch(`${site}/api/github/artifact-upload`, {
  method: "POST",
  headers: { Authorization: `Bearer ${auth.value}`, "Content-Type": "application/json" },
  body: JSON.stringify({ file: name, size: file.size }),
});
if (!response.ok) throw new Error(`Artifact authorization failed (${response.status})`);
const { uploadUrl, downloadUrl } = await response.json() as { uploadUrl: string; downloadUrl: string };

const result = await fetch(uploadUrl, {
  method: "PUT",
  headers: { "Content-Length": String(file.size) },
  body: file,
});
if (!result.ok) throw new Error(`Backblaze upload failed (${result.status})`);

async function digest(stream: ReadableStream<Uint8Array>) {
  const hash = new Bun.CryptoHasher("sha256");
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex");
}

const download = await fetch(downloadUrl);
if (!download.ok || !download.body) throw new Error(`Artifact download failed (${download.status})`);
const [expected, actual] = await Promise.all([digest(file.stream()), digest(download.body)]);
if (expected !== actual) throw new Error("Downloaded artifact SHA-256 differs from the build.");
console.log(`Verified ${name} (${file.size} bytes), SHA-256 ${actual}`);
const summary = process.env.GITHUB_STEP_SUMMARY!;
const existing = await Bun.file(summary).text().catch(() => "");
await Bun.write(summary, existing + `\n- [Download ${name}](${downloadUrl}) (7 days)\n  - SHA-256: \`${actual}\`\n`);
