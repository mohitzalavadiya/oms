import { defineConfig, globalIgnores } from "eslint/config";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextTs,
  {
    files: ["src/**/*.ts"],
  },
  globalIgnores(["dist/**", "node_modules/**"]),
]);

export default eslintConfig;
