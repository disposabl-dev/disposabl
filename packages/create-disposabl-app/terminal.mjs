import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { basename, join } from "node:path";
import * as prompts from "@clack/prompts";

const exec = promisify(execFile);

class PromptCancelled extends Error {}

function answer(value) {
  if (prompts.isCancel(value)) throw new PromptCancelled("Cancelled.");
  return value;
}

const labels = {
  web: "Web",
  android: "Android",
  ios: "iOS",
  macos: "macOS",
  linux: "Linux",
  windows: "Windows",
  api: "API",
  mcp: "MCP",
  cli: "CLI",
  "typescript-sdk": "TypeScript SDK",
  "claude-plugin": "Claude Code plugin",
  "codex-plugin": "Codex plugin",
  authentication: "Authentication",
  payments: "Payments",
};

export function createTerminal() {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  return {
    interactive,
    intro(resume) {
      if (interactive) prompts.intro(resume ? "Resume Exact setup" : "Create a Disposabl app with Exact");
    },
    async name(validate) {
      return answer(await prompts.text({
        message: "App name",
        placeholder: "my-app",
        validate: value => validate((value ?? "").trim()),
      })).trim();
    },
    async select(key, choices, defaults) {
      const selectable = key === "platforms" ? choices.filter(value => value !== "web") : choices;
      const initialValues = key === "platforms" ? defaults.filter(value => value !== "web") : defaults;
      const chosen = answer(await prompts.multiselect({
        message: key === "platforms" ? "Choose additional platforms (Web is always enabled)" : `Choose ${key}`,
        options: selectable.map(value => ({ value, label: labels[value] ?? value })),
        initialValues,
        required: false,
      }));
      return key === "platforms" ? ["web", ...chosen] : chosen;
    },
    progress(message) {
      if (interactive) prompts.log.step(message);
      else console.log(message);
    },
    async install(directory, config, signal) {
      const progress = interactive ? prompts.spinner() : null;
      if (interactive) {
        const names = ids => ids.map(id => labels[id] ?? id).join(", ") || "None";
        prompts.note([
          `App         ${basename(directory)}`,
          `Platforms   ${names(config.platforms)}`,
          `Features    ${names(config.features)}`,
        ].join("\n"), "Project setup");
      }
      progress?.start("Installing project dependencies");
      try {
        const args = ["install"];
        if (existsSync(join(directory, "bun.lock"))) args.push("--frozen-lockfile");
        await exec("bun", args, { cwd: directory, signal });
        progress?.stop("Project dependencies installed");
      } catch (error) {
        progress?.stop("Dependency installation failed");
        throw error;
      }
    },
    complete(directory, linked) {
      const deploy = linked ? "\n\nTo deploy, commit your files and run git push -u origin main." : "";
      const message = `Created ${directory}\n\ncd ${basename(directory)}\nbun run dev${deploy}`;
      if (interactive) prompts.outro(message);
      else console.log(message);
    },
    fail(error) {
      if (interactive) prompts.cancel(error.message);
      else console.error(error.message);
      return error instanceof PromptCancelled ? 130 : 1;
    },
  };
}
