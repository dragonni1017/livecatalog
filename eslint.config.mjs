import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Accessibility rules beyond Next's defaults, as errors so CI catches them.
  // The checkout form shipped with labels not tied to their inputs (no
  // accessible name on any field) and a scan of the empty cart missed it.
  {
    files: ["**/*.tsx"],
    rules: {
      "jsx-a11y/label-has-associated-control": "error",
      "jsx-a11y/click-events-have-key-events": "error",
      "jsx-a11y/no-static-element-interactions": "error",
      "jsx-a11y/img-redundant-alt": "error",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Local-only scratch scripts (gitignored; never in CI or on Vercel).
    "data/**",
  ]),
]);

export default eslintConfig;
