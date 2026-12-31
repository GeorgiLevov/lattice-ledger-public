import { Component, StrictMode, type ErrorInfo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { applyTheme, readTheme } from "./theme";
import "./fonts.css";
import "./styles.css";
import "./loading/loading.css";
import "./motion.css";
import "./switch.css";
import "./viewport.css";
import "./editorMenus.css";

applyTheme(readTheme());

type ErrorBoundaryProps = { children: ReactNode };
type ErrorBoundaryState = { error: Error | null };

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <main
          style={{
            minHeight: "100%",
            display: "grid",
            placeItems: "center",
            padding: 24,
            background: "var(--paper)",
            color: "var(--ink)",
            fontFamily: "var(--sans)",
          }}
        >
          <div style={{ maxWidth: 420, display: "grid", gap: 12 }}>
            <h1 style={{ margin: 0, fontFamily: "var(--heading)", fontSize: "1.6rem" }}>
              Something went wrong
            </h1>
            <p style={{ margin: 0, color: "var(--muted)" }}>
              Lattice Ledger hit an unexpected error. Reload the page to keep writing.
            </p>
            <button type="button" onClick={() => window.location.reload()}>
              Reload
            </button>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
