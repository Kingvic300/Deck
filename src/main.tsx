import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { SettingsProvider } from "./stores/settings";
import "@fontsource-variable/mona-sans";
import "@fontsource-variable/jetbrains-mono";
import "./styles.css";

// The tray's quick settings panel is the same app in a small window (index.html?quick=1).
const QuickPanel = lazy(() => import("./features/quick/QuickPanel"));
const quick = new URLSearchParams(window.location.search).has("quick");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {quick ? (
      <SettingsProvider>
        <Suspense fallback={null}>
          <QuickPanel />
        </Suspense>
      </SettingsProvider>
    ) : (
      <App />
    )}
  </StrictMode>,
);
