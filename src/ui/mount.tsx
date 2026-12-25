import { createRoot, type Root } from "react-dom/client";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { SidePanel } from "./panel/SidePanel";

const mounts = new WeakMap<Element, Root>();

class PanelErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    Zotero.debug(`[ZRCopilot] Panel rendering failed: ${error.stack ?? error.message}`);
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            padding: "16px",
            color: "var(--fill-primary, #1f2328)",
            fontFamily: "system-ui, sans-serif",
          }}
        >
          <strong>EIRA could not render its panel.</strong>
          <p style={{ fontSize: "12px", overflowWrap: "anywhere" }}>
            {this.state.error.message}
          </p>
          <p style={{ fontSize: "12px" }}>
            Please restart Zotero. If this continues, report this error to the
            EIRA AI project.
          </p>
        </div>
      );
    }
    return this.props.children;
  }
}

export function mountSidePanel(
  container: Element,
  options: { onClose: () => void },
): void {
  const root = createRoot(container);
  root.render(
    <PanelErrorBoundary>
      <SidePanel onClose={options.onClose} />
    </PanelErrorBoundary>,
  );
  mounts.set(container, root);
}

export function unmountSidePanel(container: Element): void {
  const root = mounts.get(container);
  if (root) {
    root.unmount();
    mounts.delete(container);
  }
}
