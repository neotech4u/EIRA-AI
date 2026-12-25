import { config } from "../../package.json";
import { PREF_PANE_ID } from "../constants";

/**
 * Register the EIRA AI pane in Zotero's Settings window. Zotero
 * unregisters plugin panes automatically on shutdown.
 *
 * The pane script is loaded through the `scripts` option (not inline handlers)
 * so it keeps working under Zotero 11's content-security restrictions.
 */
export async function registerPrefsPane(): Promise<string> {
  const base = `chrome://${config.addonRef}/content`;
  return Zotero.PreferencePanes.register({
    pluginID: config.addonID,
    id: PREF_PANE_ID,
    src: `${base}/preferences.xhtml`,
    label: config.addonName,
    image: `${base}/icons/favicon.png`,
    scripts: [`${base}/scripts/preferences.js`],
    stylesheets: [`${base}/styles/preferences.css`],
  });
}
