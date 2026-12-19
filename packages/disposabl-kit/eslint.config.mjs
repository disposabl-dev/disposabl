import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import ts from "@typescript-eslint/eslint-plugin";
import js from "@eslint/js";
import convexPlugin from "@convex-dev/eslint-plugin";
import machines from "@convex-dev/state-machines/eslint";
import { disposablMcpUiPlugin } from "./eslint-mcp-ui.mjs";

const files = ["convex/**/*.ts", "server/**/*.ts"];

export default defineConfig([
  globalIgnores(["**/_generated"]),
  {
    files,
    extends: [js.configs.recommended, ...ts.configs["flat/recommended-type-checked"]],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
      parserOptions: { project: true },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          varsIgnorePattern: "^_",
          argsIgnorePattern: "^_",
        },
      ],

      "@typescript-eslint/ban-ts-comment": "error",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/require-await": "off",
    },
  },
  ...convexPlugin.configs.recommended.map((config) => ({ ...config, files })),
  {
    files,
    ...machines.configs.recommended,
  },
  {
    files: ["convex/**/*.ts"],
    plugins: { disposabl: disposablMcpUiPlugin },
    rules: {
      "disposabl/valid-mcp-ui": "error",
    },
  },
  {
    files: ["convex/machines.ts"],
    rules: {
      "machines/no-brand-bypass": ["error", { deliverEvent: false }],
    },
  },
  {
    files: ["server/files/**/*.ts"],
    rules: {
      "machines/no-direct-state-writes": "off",
      "machines/no-optional-on-machine-tables": "off",
    },
  },
  {
    files: ["**/*.test.ts"],
    rules: {
      "machines/no-brand-bypass": "off",
    },
  },
]);
