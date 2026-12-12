import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./ui/App.js";
import "./styles/app.css";

// P044-T010: real UI entry point (replaces the T001 skeleton).
// Renders the static report viewer: input bar, presets, landing-path
// diagram, directory tree, file-effect cards, reasons chain, JSON import.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
