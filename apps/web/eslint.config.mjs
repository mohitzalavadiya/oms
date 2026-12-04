import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["src/**/*.ts", "src/**/*.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@oms/database/worker-internal",
              message:
                "Internal worker database execution APIs are forbidden in apps/web.",
            },
            {
              name: "@oms/worker",
              message:
                "Worker runtime package cannot be imported inside apps/web.",
            },
          ],
          patterns: [
            {
              group: [
                "@oms/database/worker-internal/*",
                "@oms/worker/*",
                "**/worker-internal*",
                "**/apps/worker/**",
              ],
              message:
                "Internal worker modules are strictly forbidden inside apps/web.",
            },
          ],
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
