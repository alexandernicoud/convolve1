import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { applyAccentToDocument } from "./features/accent/model";
import { initInstallCapture } from "./features/pwa/install";
import { RootErrorBoundary } from "./features/reliability/ErrorBoundary";
import { installFrontendFailureHandlers, mountBootstrapFailure } from "./features/reliability/bootstrap";
import "./index.css";
import "./features/workspace/workspace.css";

installFrontendFailureHandlers();

try {
  applyAccentToDocument("default");
  initInstallCapture();
  const root = document.getElementById("root");
  if (!root) throw new Error("Missing #root mount node");
  createRoot(root).render(
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>,
  );
} catch (error) {
  mountBootstrapFailure(error);
}
