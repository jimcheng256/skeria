import eslint from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores(["dist/", "notebooks/"]),
  eslint.configs.recommended,
  {
    files: ["**/*.ts"],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: {
        project: ["./tsconfig.json", "./tsconfig.test.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/restrict-template-expressions": [
        "error",
        { allowNumber: true },
      ],
    },
  },
  {
    files: ["src/**/*.ts"],
    ignores: ["src/tui/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/tui/**", "@earendil-works/*", "unicode-segmenter/*"],
              message:
                "Use import(), because src/tui changes globals and must not run in a kernel.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/tui/**/*.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "**/kernel/**",
                "**/storage/**",
                "**/transport/**",
                "**/cli/commands.ts",
                "**/telnet/*",
                "!**/telnet/utf8.ts",
              ],
              message: "The TUI may reach a kernel only through its socket.",
            },
            {
              group: ["**/session/**"],
              allowTypeImports: true,
              message: "The TUI may reach a kernel only through its socket.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["test/**/*.ts"],
    rules: {
      // node:test tracks the promises that test() returns.
      "@typescript-eslint/no-floating-promises": [
        "error",
        {
          allowForKnownSafeCalls: [
            { from: "package", package: "node:test", name: ["test"] },
          ],
        },
      ],
    },
  },
);
