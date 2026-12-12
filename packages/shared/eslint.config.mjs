import { defineConfig, globalIgnores } from "eslint/config";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextTs,
  {
    files: ["src/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@oms/database/worker-internal",
              message:
                "Internal worker database execution APIs are forbidden in packages/shared.",
            },
            {
              name: "@oms/worker",
              message:
                "Worker runtime package cannot be imported inside packages/shared.",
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
                "Internal worker modules are strictly forbidden inside packages/shared.",
            },
          ],
        },
      ],
    },
  },
  globalIgnores(["dist/**", "node_modules/**"]),
]);

export default eslintConfig;
