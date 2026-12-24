"use node";

import { ConvexError } from "convex/values";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { env } from "../../_generated/server";
import type { SandboxExecResult } from "./sandboxCommon";
export async function runViaSsh(opts: {
  sshHost: string;
  sshUser: string;
  sshHostKey?: string;
  command: string;
  timeoutSeconds: number;
  signal: AbortSignal;
}): Promise<SandboxExecResult> {
  const rawKey = env.CUBICLE_SSH_PRIVATE_KEY?.trim();
  if (!rawKey) {
    throw new ConvexError(
      "CUBICLE_SSH_PRIVATE_KEY is not configured. Use default exec mode (with pty: true when a TTY is needed) or configure CUBICLE_SSH_PRIVATE_KEY with Cubicle's SSH Gateway.",
    );
  }
  const dir = mkdtempSync(join(tmpdir(), "dsp-ssh-"));
  const keyPath = join(dir, "id_ed25519");
  const knownHostsPath = join(dir, "known_hosts");
  try {
    writeFileSync(keyPath, `${rawKey.replace(/\r\n/g, "\n")}\n`, { mode: 0o600 });
    chmodSync(keyPath, 0o600);
    const sshArgs = [
      "-T",
      "-i",
      keyPath,
      "-o",
      "IdentitiesOnly=yes",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=15",
    ];
    if (!opts.sshHostKey?.trim()) throw new ConvexError("Missing Cubicle SSH host key.");
    {
      writeFileSync(knownHostsPath, `${opts.sshHost} ${opts.sshHostKey.trim()}\n`, { mode: 0o600 });
      sshArgs.push("-o", "StrictHostKeyChecking=yes", "-o", `UserKnownHostsFile=${knownHostsPath}`);
    }
    sshArgs.push(`${opts.sshUser}@${opts.sshHost}`, "bash", "-s");

    return await new Promise<SandboxExecResult>((resolve) => {
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      const child = spawn("ssh", sshArgs, { stdio: ["pipe", "pipe", "pipe"] });
      // Keep the credential exports out of the process list and terminal echo.
      child.stdin.on("error", () => child.kill());
      child.stdin.end(opts.command + "\n");
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, opts.timeoutSeconds * 1000);
      const onAbort = () => child.kill("SIGTERM");
      opts.signal.addEventListener("abort", onAbort, { once: true });
      child.stdout.on("data", (d: Buffer) => {
        stdout += d.toString("utf8");
      });
      child.stderr.on("data", (d: Buffer) => {
        stderr += d.toString("utf8");
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        opts.signal.removeEventListener("abort", onAbort);
        resolve({ exitCode: code ?? (timedOut ? 124 : 1), timedOut, stdout, stderr });
      });
      child.on("error", (err) => {
        clearTimeout(timer);
        opts.signal.removeEventListener("abort", onAbort);
        resolve({ exitCode: 1, timedOut: false, stdout, stderr: err.message });
      });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
