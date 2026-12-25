import { createRoot, type Root } from "react-dom/client";
import { SidePanel } from "./panel/SidePanel";

const mounts = new WeakMap<Element, Root>();

export function mountSidePanel(
  container: Element,
  options: { onClose: () => void },
): void {
  const root = createRoot(container);
  root.render(<SidePanel onClose={options.onClose} />);
  mounts.set(container, root);
}

export function unmountSidePanel(container: Element): void {
  const root = mounts.get(container);
  if (root) {
    root.unmount();
    mounts.delete(container);
  }
}
