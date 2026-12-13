import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { applyAccentToDocument } from "./features/accent/model";
import { initInstallCapture } from "./features/pwa/install";
import "./index.css";
import "./features/workspace/workspace.css";

applyAccentToDocument("default");
initInstallCapture();

createRoot(document.getElementById("root")!).render(<App />);
