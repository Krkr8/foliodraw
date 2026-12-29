import "./assetPath";
import "../shared/bridge";
import { createRoot } from "react-dom/client";
import "@excalidraw/excalidraw/index.css";
import "./app.css";
import { App } from "./App";
import { applyTheme } from "./theme";

applyTheme();

createRoot(document.getElementById("root")!).render(<App />);
