// Installed inside the build workspace. The workspace token authorizes only its active turn.
export const pairedDeviceClient = String.raw`#!/usr/bin/env bun
import { mkdtemp, readFile, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";

const session = JSON.parse(await readFile("/dev/shm/disposabl/session.json", "utf8"));
const headers = { Authorization: "Bearer " + session.token, "Content-Type": "application/json" };
const url = new URL("/api/sandbox/device", session.origin);
async function call(body) {
  const response = await fetch(url, {
    method: "POST", headers, body: JSON.stringify(body), redirect: "error",
    signal: AbortSignal.timeout(75_000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Device request failed.");
  return result;
}

async function untilReady(body) {
  const end = Date.now() + 360_000;
  let waiting = false;
  for (;;) {
    const result = await call(body);
    if (result.state !== "starting") return result;
    if (Date.now() >= end) throw new Error("Timed out waiting for the device sandbox.");
    if (!waiting) process.stderr.write("Starting the Android and iPhone test sandbox.\n");
    waiting = true;
    await Bun.sleep(4_000);
  }
}

async function transfer(details, path) {
  const destination = new URL(details.url);
  if (destination.protocol !== "https:" || !destination.hostname.endsWith(".boat.dev")) {
    throw new Error("Unexpected Boat transfer host.");
  }
  const file = details.method === "PUT" ? Bun.file(path) : undefined;
  const result = await fetch(destination, { method: details.method, body: file, redirect: "error", signal: AbortSignal.timeout(120_000) });
  if (!result.ok) throw new Error("Device file transfer failed with HTTP " + result.status + ".");
  if (details.method === "GET") {
    const temp = await mkdtemp(join(dirname(resolve(path)), ".device-image-"));
    try {
      const screenshot = join(temp, "screenshot.png");
      await Bun.write(screenshot, result);
      await rename(screenshot, path);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
}

async function install(path, platform) {
  const info = await stat(path);
  const ext = path.endsWith(".tar.gz") ? "tar.gz" : path.split(".").at(-1);
  if (info.isDirectory() && platform === "iphone-duo" && path.endsWith(".app")) {
    const temp = await mkdtemp(join(tmpdir(), "device-app-"));
    try {
      const archive = join(temp, "install.app.tar.gz");
      const file = resolve(path);
      const packed = Bun.spawn(["tar", "-czf", archive, "-C", dirname(file), basename(file)], { stdout: "ignore", stderr: "inherit" });
      if (await packed.exited !== 0) throw new Error("Could not archive the iPhone app.");
      return await install(archive, platform);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
  if (!info.isFile() || !ext || !(platform === "android" ? ext === "apk" : ext === "ipa" || ext === "tar.gz")) {
    throw new Error("Choose an APK for Android or an app archive for iPhone.");
  }
  const upload = await untilReady({ action: "upload", extension: ext });
  await transfer(upload.transfer, path);
  return upload.artifact;
}

async function main() {
  const [platform, action, ...args] = process.argv.slice(2);
  if (platform === "start-bg") return;
  if (platform === "status" || platform === "start" ||
      ((platform === "android" || platform === "iphone-duo") && (action === "status" || action === "start"))) {
    await untilReady({ action: "status" });
    process.stdout.write("Android and iPhone are ready.\n");
    return;
  }
  if (platform !== "android" && platform !== "iphone-duo") throw new Error("Choose Android or iPhone.");
  const androidScreenshot = platform === "android" && action === "screenshot";
  if (!androidScreenshot && action !== (platform === "android" ? "adb" : "sim")) throw new Error("Unsupported device command.");
  const screenshot = androidScreenshot || args[0] === "screenshot";
  let output;
  let command = args;
  if (screenshot) {
    output = androidScreenshot ? args[0] : args[1] === "-o" ? args[2] : args[1];
    if (!output) throw new Error("Supply a destination PNG path.");
    command = ["screenshot"];
  } else if (args[0] === "install") {
    const path = args.at(-1);
    if (!path || args.length < 2) throw new Error("Supply an app artifact.");
    command = [...args.slice(0, -1), await install(path, platform)];
  }
  const result = await untilReady({ action: "command", platform, args: command });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (output && result.exitCode === 0 && result.transfer) await transfer(result.transfer, output);
  process.exitCode = result.exitCode ?? 1;
}

try {
  await main();
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : "Device command failed.") + "\n");
  process.exitCode = 1;
}
`;
