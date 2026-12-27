import { config } from "../../package.json";
import { companionService } from "../services/companionService";
import { SidePaneManager } from "./sidePane";
import { panelStore } from "../ui/store";

/**
 * Adds an "Ask AI" action to Zotero's official reader text-selection popup.
 * Captures the attachment ID and selected text synchronously before awaiting.
 */
export function registerReaderSelectionPopup(sidePane: SidePaneManager): void {
  const handler = (event: any) => {
    try {
      const { reader, doc, params, append } = event;
      const annotation = params?.annotation ?? {};
      const selectedText = String(annotation.text ?? "").trim();
      if (!selectedText) return;

      const button = doc.createElement("button") as HTMLButtonElement;
      button.className = "zrcopilot-reader-ask";
      button.type = "button";
      button.textContent = "✦ Ask AI";
      button.title = "Ask EIRA AI about this passage";
      button.style.cssText = [
        "font: inherit",
        "font-weight: 600",
        "color: #fff",
        "background: #2563eb",
        "border: 0",
        "border-radius: 6px",
        "padding: 4px 10px",
        "margin: 2px 4px",
        "cursor: pointer",
      ].join(";");

      button.addEventListener("click", (clickEvent) => {
        clickEvent.preventDefault();
        clickEvent.stopPropagation();
        // Capture synchronously; the reader tab or selection may change while
        // the async context lookup is in flight.
        const attachmentID: number | undefined = reader?.itemID;
        const tabID: string | undefined = reader?.tabID;
        const pageLabel = String(
          annotation.pageLabel ?? annotation.position?.pageIndex ?? "",
        );
        const win = sidePane.findWindowForReader(reader);
        if (win) {
          sidePane.open(win);
        }
        // Hide Zotero's selection popup, if it stays open.
        try {
          doc.defaultView?.getSelection?.()?.removeAllRanges();
        } catch {
          // Not critical.
        }
        companionService.notifyReaderSelection();
        void panelStore.addReaderSelection({
          attachmentID,
          selectedText,
          pageLabel,
        });
        Zotero.debug(
          `[ZRCopilot] Reader selection captured (tab ${tabID ?? "?"}, attachment ${
            attachmentID ?? "?"
          })`,
        );
      });

      append(button);
    } catch (error) {
      Zotero.debug(`[ZRCopilot] Reader popup handler failed: ${String(error)}`);
    }
  };

  Zotero.Reader.registerEventListener(
    "renderTextSelectionPopup",
    handler as any,
    config.addonID,
  );
}
