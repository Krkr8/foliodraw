import "./assetPath";
import "../shared/bridge";
import { createRoot } from "react-dom/client";
import "@excalidraw/excalidraw/index.css";
import "./app.css";
import { App } from "./App";
import { watchForCalm } from "./calm";
import { loadArabicFont } from "./editor/arabicFont";
import { watchPen } from "./penUp";
import { loadSettings } from "./settings/useSettings";
import { applyTheme } from "./theme";

applyTheme();
watchForCalm();
watchPen();

void loadArabicFont().catch(() => {});
await loadSettings();
createRoot(document.getElementById("root")!).render(<App />);
