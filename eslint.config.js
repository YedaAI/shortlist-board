import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "coverage/**", "node_modules/**", ".dependency-cruiser.cjs"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "no-restricted-syntax": [
        "error",
        { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: "No raw HTML: model output and voter names are untrusted (ARCHITECTURE.md, XSS)." },
        { selector: "CallExpression[callee.property.name=/^(setContent|bindTooltip|bindPopup)$/][arguments.0.type=/Literal|TemplateLiteral/]", message: "Leaflet HTML sink: pass a DOM node built with textContent (L1)." },
        { selector: "Property[key.name='html']", message: "Leaflet divIcon html is an HTML sink (L1)." },
        { selector: "MemberExpression[property.name='innerHTML']", message: "No innerHTML: build DOM with textContent." },
      ],
      "no-restricted-properties": ["error", { object: "localStorage", property: "setItem", message: "Use web/board/storage (owner tokens only; never the BYOK key)." }],
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
  {
    files: ["src/web/board/storage.ts", "tests/**"],
    rules: { "no-restricted-properties": "off" },
  },
);
