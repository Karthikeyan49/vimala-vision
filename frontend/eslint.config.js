import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "dist",
      "src/pages/preview-demos/**",
      "src/components/preview-staging/**",
      "test-parsers.mjs",
    ],
  },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      "@typescript-eslint/no-unused-vars": "off",
      // This application deliberately runs with `noImplicitAny: false`; the
      // lint rule must not contradict the compiler contract for legacy APIs.
      "@typescript-eslint/no-explicit-any": "off",
      // shadcn's prop aliases intentionally extend a base interface unchanged.
      "@typescript-eslint/no-empty-object-type": "off",
      // Tailwind's v3 plugin loader is CommonJS by contract.
      "@typescript-eslint/no-require-imports": "off",
      // Invoice parsers keep explicit separators in dense marketplace regexes;
      // the extra escapes are intentional readability, not different syntax.
      "no-useless-escape": "off",
    },
  },
);
