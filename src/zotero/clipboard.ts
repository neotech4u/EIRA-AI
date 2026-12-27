/**
 * Copy text to the system clipboard inside Zotero 11 chrome windows without
 * requiring Web clipboard permissions.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    const helper = Cc?.["@mozilla.org/widget/clipboardhelper;1"]?.getService?.(
      Ci.nsIClipboardHelper,
    ) as { copyString?: (value: string) => void } | undefined;
    if (helper && typeof helper.copyString === "function") {
      helper.copyString(text);
      return true;
    }
  } catch {
    // Fall through to Navigator Clipboard API.
  }

  try {
    const nav = (Zotero.getMainWindow?.() as any)?.navigator;
    if (nav?.clipboard?.writeText) {
      await nav.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through.
  }

  return false;
}
