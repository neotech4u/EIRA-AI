import { config } from "../../package.json";
import { companionService } from "../services/companionService";
import { focusTimerService } from "../services/focusTimerService";
import { mountSidePanel, unmountSidePanel } from "../ui/mount";
import { getPref, setPref } from "../utils/prefs";

const PREFIX = config.addonRef;
export const SIDE_PANE_ID = `${PREFIX}-sidepane`;
export const SIDE_SPLITTER_ID = `${PREFIX}-sidepane-splitter`;
export const SIDE_ROOT_ID = `${PREFIX}-sidepane-root`;
export const TOGGLE_BUTTON_ID = `${PREFIX}-toolbar-toggle`;
export const SIDE_STYLE_ID = `${PREFIX}-sidepane-style`;

const DEFAULT_WIDTH = 380;
const MIN_WIDTH = 300;
const MAX_WIDTH = 680;

interface WindowDock {
  window: Window;
  host: Element;
  splitter: any;
  pane: any;
  root: HTMLElement | null;
  collapsed: boolean;
}

function log(message: string, error?: unknown): void {
  const detail = error instanceof Error ? `: ${error.message}` : "";
  Zotero.debug(`[ZRCopilot] ${message}${detail}`);
}

function clampWidth(width: number): number {
  const value = Number.isFinite(width) ? width : DEFAULT_WIDTH;
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(value)));
}

/**
 * Owns the persistent right-hand side panel in every Zotero 11 main window.
 *
 * Zotero has no public API for a standalone sidebar, so the panel is injected
 * into the window's outer horizontal box, after #zotero-context-pane. It lives
 * outside #tabs-deck and is therefore shared by library and reader tabs.
 */
export class SidePaneManager {
  private docks = new WeakMap<Window, WindowDock>();
  private allDocks = new Set<WindowDock>();

  ensureForWindow(win: any): WindowDock | null {
    const doc: Document = win.document;
    const existing = this.docks.get(win);
    if (existing && existing.pane?.isConnected) {
      return existing;
    }

    // The outer hbox holds tabs-deck, the context splitter, and the context
    // pane. #zotero-context-pane is its last child in Zotero 11.
    const contextPane = doc.getElementById("zotero-context-pane");
    const host: Element | null =
      contextPane?.parentElement ??
      doc.querySelector("#zotero-pane-stack > hbox") ??
      null;
    if (!host) {
      log("Could not find the main window layout; side panel not injected");
      return null;
    }

    this.injectStyle(doc);

    const splitter = doc.createXULElement("splitter") as any;
    splitter.id = SIDE_SPLITTER_ID;
    splitter.setAttribute("orient", "horizontal");
    splitter.setAttribute("resizebefore", "none");
    splitter.setAttribute("resizeafter", "closest");
    splitter.setAttribute("collapse", "after");
    const grippy = doc.createXULElement("grippy");
    splitter.appendChild(grippy);

    const pane = doc.createXULElement("vbox") as any;
    pane.id = SIDE_PANE_ID;
    pane.setAttribute("flex", "0");
    pane.style.minWidth = `${MIN_WIDTH}px`;
    pane.style.minHeight = "0";
    pane.style.overflow = "hidden";
    pane.style.height = "100%";

    const root = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "div",
    ) as HTMLElement;
    root.id = SIDE_ROOT_ID;
    root.className = "zrcopilot-root";
    root.setAttribute("flex", "1");
    root.style.display = "flex";
    root.style.flexDirection = "column";
    root.style.width = "100%";
    root.style.height = "100%";
    root.style.minHeight = "0";
    root.style.overflow = "hidden";
    pane.appendChild(root);

    // Insert after the context pane so our dock is the right-most element.
    if (contextPane?.parentElement === host) {
      contextPane.after(splitter, pane);
    } else {
      host.append(splitter, pane);
    }

    const width = clampWidth(Number(getPref("panelWidth") || DEFAULT_WIDTH));
    this.applyWidth(pane, width);

    this.addToolbarButton(win);
    const dock: WindowDock = { window: win, host, splitter, pane, root, collapsed: false };
    this.docks.set(win, dock);
    this.allDocks.add(dock);

    splitter.addEventListener("command", () => this.persistWidth(dock));
    splitter.addEventListener("mouseup", () => this.persistWidth(dock));

    try {
      mountSidePanel(root, {
        onClose: () => this.setCollapsed(win, true),
      });
    } catch (error) {
      log("React panel failed to mount", error);
    }

    this.applyCollapsed(dock, Boolean(getPref("panelCollapsed")));
    return dock;
  }

  private applyCollapsed(dock: WindowDock, collapsed: boolean): void {
    dock.collapsed = collapsed;
    // Zotero 11 uses presence-based boolean XUL attributes, so use properties.
    dock.pane.hidden = collapsed;
    dock.splitter.hidden = collapsed;
    const button = (dock.window as any).document.getElementById(TOGGLE_BUTTON_ID);
    if (button) {
      button.toggleAttribute("selected", !collapsed);
    }
  }

  private injectStyle(doc: Document): void {
    if (doc.getElementById(SIDE_STYLE_ID)) return;
    const link = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "link",
    ) as HTMLLinkElement;
    link.id = SIDE_STYLE_ID;
    link.rel = "stylesheet";
    link.type = "text/css";
    link.href = `chrome://${config.addonRef}/content/styles/sidepanel.css`;
    doc.documentElement?.appendChild(link);
  }

  private addToolbarButton(win: any): void {
    const doc: Document = win.document;
    if (doc.getElementById(TOGGLE_BUTTON_ID)) return;
    const toolbar = doc.getElementById("zotero-tabs-toolbar");
    if (!toolbar) return;
    const button = doc.createXULElement("toolbarbutton") as any;
    button.id = TOGGLE_BUTTON_ID;
    button.classList.add("zotero-tb-button", "zrcopilot-toolbar-toggle");
    button.setAttribute("tabindex", "-1");
    button.setAttribute("label", "✦");
    button.setAttribute("tooltiptext", "Toggle EIRA AI");
    button.addEventListener("command", () => this.toggle(win));
    toolbar.insertBefore(button, toolbar.firstChild);
  }

  private applyWidth(pane: any, width: number): void {
    const w = clampWidth(width);
    pane.style.width = `${w}px`;
    pane.style.flex = "0 0 auto";
    pane.style.maxWidth = `${MAX_WIDTH}px`;
    pane.style.minWidth = `${MIN_WIDTH}px`;
  }

  private persistWidth(dock: WindowDock): void {
    try {
      if (dock.collapsed || !dock.pane?.isConnected) return;
      const width = dock.pane.getBoundingClientRect().width;
      if (width >= MIN_WIDTH) {
        setPref("panelWidth", clampWidth(width));
      }
    } catch (error) {
      log("Could not persist side panel width", error);
    }
  }

  setCollapsed(
    win: Window,
    collapsed: boolean,
    options: { persist?: boolean } = {},
  ): void {
    const dock = this.ensureForWindow(win);
    if (!dock) return;
    if (collapsed && !dock.collapsed) {
      this.persistWidth(dock);
    }
    this.applyCollapsed(dock, collapsed);
    if (!collapsed) {
      focusTimerService.syncNow();
      companionService.notifyPanelOpened();
    }
    if (options.persist !== false) {
      setPref("panelCollapsed", collapsed);
    }
  }

  toggle(win: Window): void {
    const dock = this.ensureForWindow(win);
    if (!dock) return;
    this.setCollapsed(win, !dock.collapsed);
  }

  open(win: Window): void {
    this.setCollapsed(win, false);
  }

  /** Find the main window that owns a reader tab. */
  findWindowForReader(reader: any): any {
    const candidate = reader?._window;
    if (candidate?.document?.getElementById("zotero-pane-stack")) {
      return candidate;
    }
    try {
      const wins = Zotero.getMainWindows() as any[];
      for (const win of wins) {
        if (win?.Zotero_Tabs?.selectedID === reader?.tabID) {
          return win;
        }
      }
      return Zotero.getMainWindow();
    } catch {
      return undefined;
    }
  }

  removeForWindow(win: any): void {
    const doc: Document | undefined = win?.document;
    const dock = this.docks.get(win);
    if (dock) {
      if (!dock.collapsed) {
        this.persistWidth(dock);
      }
      try {
        if (dock.root) {
          unmountSidePanel(dock.root);
        }
      } catch (error) {
        log("Could not unmount side panel", error);
      }
      dock.pane?.remove();
      dock.splitter?.remove();
      this.allDocks.delete(dock);
      this.docks.delete(win);
    } else if (doc) {
      doc.getElementById(SIDE_PANE_ID)?.remove();
      doc.getElementById(SIDE_SPLITTER_ID)?.remove();
    }
    doc?.getElementById(TOGGLE_BUTTON_ID)?.remove();
    doc?.getElementById(SIDE_STYLE_ID)?.remove();
  }

  removeAll(): void {
    for (const dock of [...this.allDocks]) {
      this.removeForWindow(dock.window);
    }
    this.allDocks.clear();
  }
}

export const sidePane = new SidePaneManager();
