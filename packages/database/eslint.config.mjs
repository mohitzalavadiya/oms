import { defineConfig, globalIgnores } from "eslint/config";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextTs,
  {
    files: ["src/**/*.ts"],
  },
  {
    // Legacy Phase 2 file preserved intact without altering rate-limit semantics
    files: ["src/rate-limit.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
  globalIgnores(["dist/**", "node_modules/**"]),
]);

export default eslintConfig;
