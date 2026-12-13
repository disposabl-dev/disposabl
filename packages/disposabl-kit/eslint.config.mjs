import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import ts from "@typescript-eslint/eslint-plugin";
import js from "@eslint/js";
import convexPlugin from "@convex-dev/eslint-plugin";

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
]);
