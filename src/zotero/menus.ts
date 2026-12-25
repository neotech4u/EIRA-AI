import { config } from "../../package.json";
import { panelStore } from "../ui/store";
import { sidePane } from "./sidePane";

const MENU_ID = `${config.addonRef}-ask-eira`;
const MENU_L10N_ID = `${config.addonRef}-menu-ask-eira`;

function openWithItems(items: any[]): void {
  try {
    const win = Zotero.getMainWindow();
    if (win) sidePane.open(win);
    void panelStore.addItemsToContext(items);
  } catch (error) {
    Zotero.debug(`[ZRCopilot] Context menu failed: ${String(error)}`);
  }
}

function menuItem() {
  return {
    menuType: "menuitem" as const,
    l10nID: MENU_L10N_ID,
    icon: `chrome://${config.addonRef}/content/icons/favicon@0.5x.png`,
    onShowing: (_event: Event, context: any) => {
      context.setVisible(Boolean(context.items?.length));
      context.setEnabled(Boolean(context.items?.length));
    },
    onCommand: (_event: Event, context: any) => {
      openWithItems(context.items ?? []);
    },
  };
}

/** Register EIRA access in both library and item-pane context menus. */
export function registerMenus(): void {
  if (!Zotero.MenuManager?.registerMenu) {
    Zotero.debug("[ZRCopilot] Zotero.MenuManager is unavailable");
    return;
  }
  for (const target of ["main/library/item", "itemPane/info/row"] as const) {
    const result = Zotero.MenuManager.registerMenu({
      menuID: `${MENU_ID}-${target.replaceAll("/", "-")}`,
      pluginID: config.addonID,
      target,
      menus: [menuItem() as any],
    });
    if (!result) {
      Zotero.debug(`[ZRCopilot] Could not register menu for ${target}`);
    }
  }
}

export function unregisterMenus(): void {
  for (const target of ["main/library/item", "itemPane/info/row"]) {
    try {
      Zotero.MenuManager.unregisterMenu(
        `${MENU_ID}-${target.replaceAll("/", "-")}`,
      );
    } catch {
      // Zotero also unregisters plugin menus during shutdown.
    }
  }
}
