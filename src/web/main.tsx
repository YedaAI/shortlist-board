// Browser entry (excluded from coverage: it only mounts the App).
import "./zod-jitless";
import { createRoot } from "react-dom/client";
import { App } from "./board";
import "./styles.css";

createRoot(document.getElementById("root")!).render(<App />);
