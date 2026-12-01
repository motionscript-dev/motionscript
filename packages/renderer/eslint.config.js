// eslint.config.js
import tseslint from "typescript-eslint";
import { defineConfig, globalIgnores } from "eslint/config";

export default defineConfig([
  globalIgnores(["dist", "target", "web/dist", "web/pkg*", "web/public"]),
  {
    files: ["**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
    },
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      // Fail on unused imports / variables, but never on unused *parameters*:
      // an overridable hook is routinely empty (`declareAssets(assets) {}`),
      // and renaming its parameter to `_assets` just to satisfy the linter
      // hides the real name from anyone overriding it.
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          args: "none",
          varsIgnorePattern: "^_",
          caughtErrors: "none",
        },
      ],
      // A server installs this package too, and the library build bundles anything but core: a platform's media
      // library is handed in by the platform (`StorageOptions.videos`), never imported here.
      "no-restricted-imports": ["error", {
        patterns: [{ group: ["mediabunny", "mediabunny/*", "@mediabunny/*"], message: "@motionscript/browser passes its video opener in." }],
      }],
    },
  },
]);
