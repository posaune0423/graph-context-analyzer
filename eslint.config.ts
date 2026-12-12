import js from "@eslint/js"
import prettier from "eslint-config-prettier"
import globals from "globals"
import tseslint from "typescript-eslint"

export default tseslint.config(
  { ignores: ["node_modules/**"] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    // The collector and server run under Bun; the board runs in the browser.
    languageOptions: { globals: { ...globals.node, ...globals.browser, Bun: "readonly" } },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { varsIgnorePattern: "^_", argsIgnorePattern: "^_" }],
      // The CJK ranges in contract.ts's token estimate include the ideographic space.
      "no-irregular-whitespace": ["error", { skipRegExps: true }],
    },
  },
  {
    // Transcript and database rows are untyped JSON; the parsers read them field by field.
    files: ["src/lib/claude.ts", "src/lib/codex.ts", "src/lib/orca.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  prettier,
)
