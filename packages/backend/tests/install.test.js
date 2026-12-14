import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineTestApp } from "convex-test";
import { httpRouter } from "convex/server";
import { cliConfig } from "@disposabl/kit/cli";
import { createInstallHandler, renderInstallScript } from "@disposabl/kit/server/lib/install";
import schema from "../convex/schema";

const router = httpRouter();
if (cliConfig) {
  router.route({ path: "/install.sh", method: "GET", handler: createInstallHandler(cliConfig) });
}
const { createTest } = defineTestApp({ schema }).defineModules({
  http: { default: router },
});

test("GET /install.sh serves a valid POSIX installer script for the Disposabl CLI", async () => {
  expect(cliConfig).toEqual({
    name: "Disposabl",
    packageName: "@disposabl/cli",
    bin: "disposabl",
    private: false,
  });

  const t = createTest();
  const response = await t.fetch("/install.sh", { method: "GET" });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");

  const script = await response.text();
  expect(script.startsWith("#!/bin/sh\n")).toBe(true);
  expect(script).toContain("PACKAGE='@disposabl/cli'");
  expect(script).toContain("BIN='disposabl'");

  const syntax = Bun.spawnSync(["/bin/sh", "-n"], {
    stdin: new TextEncoder().encode(script),
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(syntax.exitCode).toBe(0);
});

test("install.sh installs with bun or npm, honors version overrides, and rejects unsafe versions", () => {
  if (!cliConfig) throw new Error("Expected cliConfig to be present");
  const script = renderInstallScript(cliConfig);
  const dir = mkdtempSync(join(tmpdir(), "disposabl-install-sh-"));
  const scriptPath = join(dir, "install.sh");
  writeFileSync(scriptPath, script);

  try {
    // 1. Bun path
    const bunBinDir = join(dir, "bun-env");
    const bunLog = join(dir, "bun.log");
    const bunInstallDir = join(dir, "bun-home");
    const bunGlobalBin = join(bunInstallDir, "bin");
    Bun.spawnSync(["/bin/mkdir", "-p", bunBinDir, bunGlobalBin]);
    writeFileSync(
      join(bunBinDir, "bun"),
      `#!/bin/sh\nprintf '%s\\n' "$*" > ${JSON.stringify(bunLog)}\n`,
    );
    writeFileSync(join(bunGlobalBin, "disposabl"), `#!/bin/sh\necho "7.0.0"\n`);
    chmodSync(join(bunBinDir, "bun"), 0o755);
    chmodSync(join(bunGlobalBin, "disposabl"), 0o755);

    const bunRun = Bun.spawnSync(["/bin/sh", scriptPath], {
      env: {
        PATH: `${bunBinDir}:/usr/bin:/bin`,
        HOME: dir,
        BUN_INSTALL: bunInstallDir,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(bunRun.exitCode).toBe(0);
    expect(readFileSync(bunLog, "utf8").trim()).toBe("add -g @disposabl/cli@latest");
    expect(bunRun.stdout.toString()).toContain("Installed Disposabl CLI (disposabl 7.0.0).");

    // 2. npm path with explicit DISPOSABL_VERSION override
    const npmBinDir = join(dir, "npm-env");
    const npmLog = join(dir, "npm.log");
    Bun.spawnSync(["/bin/mkdir", "-p", npmBinDir]);
    writeFileSync(
      join(npmBinDir, "npm"),
      `#!/bin/sh\nprintf '%s\\n' "$*" > ${JSON.stringify(npmLog)}\n`,
    );
    writeFileSync(join(npmBinDir, "disposabl"), `#!/bin/sh\necho "7.2.0"\n`);
    chmodSync(join(npmBinDir, "npm"), 0o755);
    chmodSync(join(npmBinDir, "disposabl"), 0o755);

    const npmRun = Bun.spawnSync(["/bin/sh", scriptPath], {
      env: {
        PATH: `${npmBinDir}:/usr/bin:/bin`,
        HOME: dir,
        DISPOSABL_VERSION: "7.2.0",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(npmRun.exitCode).toBe(0);
    expect(readFileSync(npmLog, "utf8").trim()).toBe("install -g @disposabl/cli@7.2.0");
    expect(npmRun.stdout.toString()).toContain("Installed Disposabl CLI (disposabl 7.2.0).");

    // 3. Rejects shell-unsafe VERSION values
    const badVersion = Bun.spawnSync(["/bin/sh", scriptPath], {
      env: {
        PATH: `${npmBinDir}:/usr/bin:/bin`,
        HOME: dir,
        DISPOSABL_VERSION: "7.0.0; echo injected",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(badVersion.exitCode).toBe(1);
    expect(badVersion.stderr.toString()).toContain("Invalid version:");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderInstallScript rejects unsafe package or bin names", () => {
  expect(() =>
    renderInstallScript({
      name: "Bad",
      packageName: "@evil/pkg; rm -rf /",
      bin: "good",
      private: false,
    }),
  ).toThrow(/Invalid CLI package name/);
  expect(() =>
    renderInstallScript({
      name: "Bad",
      packageName: "@disposabl/cli",
      bin: "bad$(whoami)",
      private: false,
    }),
  ).toThrow(/Invalid CLI bin name/);
});
