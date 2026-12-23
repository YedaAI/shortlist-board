/** Boundary contract: ARCHITECTURE.md "Dependency direction". */
module.exports = {
  forbidden: [
    { name: "core-is-pure", severity: "error", from: { path: "^src/core" },
      to: { path: "^(src/(server|web)|evals|node_modules/(?!zod/))|^node:|^(fs|path|crypto|http|https|os|child_process)$", dependencyTypesNot: ["type-only"] } },
    { name: "core-no-node-builtins", severity: "error", from: { path: "^src/core" }, to: { dependencyTypes: ["core"] } },
    { name: "web-not-server", severity: "error", from: { path: "^src/web" }, to: { path: "^src/server" } },
    { name: "server-not-web", severity: "error", from: { path: "^src/server" }, to: { path: "^src/web" } },
    { name: "db-only-in-store", severity: "error", from: { path: "^src/(?!server/store)" }, to: { path: "node_modules/(pg|@electric-sql/pglite)/" } },
    { name: "leaflet-only-in-map", severity: "error", from: { path: "^src/(?!web/map)" }, to: { path: "node_modules/leaflet/" } },
    { name: "api-only-http", severity: "error", from: { path: "^api/" }, to: { path: "^src/(?!server/http/index\\.ts$)" } },
    { name: "no-deep-imports", severity: "error",
      from: { path: "^src/([^/]+)/([^/]+)/" },
      to: { path: "^src/([^/]+)/([^/]+)/(?!index\\.tsx?$)", pathNot: "^src/$1/$2/" } },
    { name: "src-not-evals", severity: "error", from: { path: "^src" }, to: { path: "^evals" } },
    { name: "no-circular", severity: "error", from: {}, to: { circular: true } },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "require", "node", "default"] },
  },
};
