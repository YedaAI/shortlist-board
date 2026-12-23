// The app shell: "/" creates a board, "/b#<token>" opens one. Tokens stay in the
// fragment, so they never reach the server in a path, a query or a Referer.
import { useEffect, useState } from "react";
import type { FetchFn } from "../../core/ai";
import { createApi, remoteSteps, type Api, type Config } from "../api";
import { byokSteps, getKey } from "../byok";
import { BoardPage } from "./BoardPage";
import { CreatePage } from "./CreatePage";

export { manualOptions, MANUAL_CATALOG } from "./CreatePage";
export * from "./storage";

export interface Route {
  page: "create" | "board";
  token: string;
}

export function parseRoute(loc: Pick<Location, "pathname" | "hash">): Route {
  const token = loc.hash.replace(/^#/, "");
  return loc.pathname === "/b" && /^[A-Za-z0-9_-]{22}$/.test(token) ? { page: "board", token } : { page: "create", token: "" };
}

const OFF: Config = { demoAi: false, model: "", tileUrl: "https://tile.openstreetmap.org/{z}/{x}/{y}.png", tileAttribution: "© OpenStreetMap contributors", tileAttributionUrl: "https://www.openstreetmap.org/copyright" };
const DEFAULT_API = createApi();

export function App({ api = DEFAULT_API, byokFetch = (u, i) => fetch(u, i) as never }: { api?: Api; byokFetch?: FetchFn }) {
  const [route, setRoute] = useState(parseRoute(window.location));
  const [config, setConfig] = useState<Config>(OFF);

  useEffect(() => {
    api.config().then(setConfig, () => setConfig(OFF));
    const onPop = () => setRoute(parseRoute(window.location));
    window.addEventListener("popstate", onPop);
    window.addEventListener("hashchange", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("hashchange", onPop);
    };
  }, [api]);

  const go = (path: string) => {
    window.history.pushState(null, "", path);
    setRoute(parseRoute(window.location));
  };

  /** BYOK when a key is set, else the demo endpoints when the demo is on, else none. */
  const stepsFor = (mode: "demo" | "byok", token?: string) => {
    const key = getKey();
    if (mode === "byok" || key) return key ? byokSteps(key, byokFetch) : null;
    return config.demoAi ? remoteSteps(api, token) : null;
  };

  const page =
    route.page === "board" ? (
      <BoardPage
        key={route.token}
        api={api}
        token={route.token}
        config={config}
        steps={(token) => stepsFor("demo", token)}
        origin={window.location.origin}
        onHome={() => go("/")}
        onToken={(t) => go(`/b#${t}`)}
      />
    ) : (
      <CreatePage api={api} demoAi={config.demoAi} steps={(mode) => stepsFor(mode)} onOpen={(t) => go(`/b#${t}`)} />
    );
  return (
    <>
      {page}
      <SiteFooter />
    </>
  );
}

/** Static pages in public/ (no SPA route), so they also load when the app fails. */
function SiteFooter() {
  return (
    <footer className="site-footer">
      <a href="/privacy.html">Privacy</a>
      <span aria-hidden="true"> · </span>
      <a href="/terms.html">Terms</a>
    </footer>
  );
}
