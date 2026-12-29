import "./assetPath";
import "../shared/bridge";
import { createRoot } from "react-dom/client";
import "@excalidraw/excalidraw/index.css";
import "./app.css";
import { App } from "./App";
import { loadArabicFont } from "./editor/arabicFont";
import { loadSettings } from "./settings/useSettings";
import { applyTheme } from "./theme";

applyTheme();

void loadArabicFont().catch(() => {});
await loadSettings();
createRoot(document.getElementById("root")!).render(<App />);
