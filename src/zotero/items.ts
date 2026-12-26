import type { PaperBrief } from "../core/prompt";

export interface PaperLookup {
  paper: PaperBrief;
  attachmentKey?: string;
  itemID?: number;
}

export function extractYear(date: string): string {
  const match = /\b(1[5-9]\d{2}|20\d{2})\b/.exec(date || "");
  return match ? match[1] : "";
}

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function creatorName(creator: any): string {
  const name = [creator.firstName, creator.lastName]
    .filter((part) => typeof part === "string" && part.trim())
    .join(" ")
    .trim();
  return name || creator.name || "";
}

function itemTypeLabel(item: any): string {
  try {
    return Zotero.ItemTypes.getLocalizedString(item.itemTypeID) || item.itemType || "";
  } catch {
    return item.itemType || "";
  }
}

function noteTexts(item: any): string[] {
  try {
    const ids: number[] = item.getNotes?.() ?? [];
    const notes: string[] = [];
    for (const id of ids.slice(0, 3)) {
      const note = Zotero.Items.get(id) as any;
      const html = note?.getNote?.() ?? "";
      const text = stripHtml(String(html));
      if (text) {
        notes.push(text.slice(0, 600));
      }
    }
    return notes;
  } catch {
    return [];
  }
}

export function itemToPaperBrief(item: any): PaperBrief {
  if (!item || typeof item.getField !== "function") {
    return {
      itemKey: "",
      title: "",
      creators: [],
      year: "",
      itemType: "",
      abstract: "",
      tags: [],
    };
  }
  return {
    itemKey: item.key ?? "",
    title: String(item.getField("title") ?? ""),
    creators: (item.getCreators?.() ?? [])
      .map(creatorName)
      .filter((name: string) => name),
    year: extractYear(String(item.getField("date") ?? "")),
    itemType: itemTypeLabel(item),
    abstract: String(item.getField("abstractNote") ?? ""),
    tags: (item.getTags?.() ?? [])
      .map((tag: { tag: string }) => tag.tag)
      .filter((tag: string) => typeof tag === "string" && tag),
    notes: noteTexts(item),
  };
}

async function ensureItemLoaded(item: any): Promise<any> {
  if (!item) return item;
  try {
    if (typeof item.loadDataType === "function") {
      await Promise.all([
        item.loadDataType("itemData"),
        item.loadDataType("creators"),
        item.loadDataType("tags"),
      ]);
    }
  } catch {
    // Older/mock items may not implement loadDataType.
  }
  return item;
}

async function resolveParentItem(attachmentOrItem: any): Promise<any | null> {
  if (!attachmentOrItem) {
    return null;
  }
  if (attachmentOrItem.isRegularItem?.()) {
    return ensureItemLoaded(attachmentOrItem);
  }
  const parentID = attachmentOrItem.parentItemID ?? attachmentOrItem.parentID;
  if (!parentID) {
    return null;
  }
  const parent = await Zotero.Items.getAsync(parentID);
  return parent ? ensureItemLoaded(parent) : null;
}

/** Build paper context from a reader's attachment item ID. */
export async function lookupByAttachmentID(
  attachmentID: number | undefined,
): Promise<PaperLookup | null> {
  if (!attachmentID || !Zotero.Items) {
    return null;
  }
  try {
    const attachment = await Zotero.Items.getAsync(attachmentID);
    if (!attachment) {
      return null;
    }
    const parent = await resolveParentItem(attachment);
    if (!parent) {
      return null;
    }
    return {
      paper: itemToPaperBrief(parent),
      attachmentKey: (attachment as any).key,
      itemID: parent.id,
    };
  } catch (error) {
    Zotero.debug(`[ZRCopilot] lookupByAttachmentID failed: ${String(error)}`);
    return null;
  }
}

export async function lookupByItemID(itemID: number): Promise<PaperLookup | null> {
  try {
    const item = await Zotero.Items.getAsync(itemID);
    const parent = await resolveParentItem(item);
    if (!parent) {
      return null;
    }
    return {
      paper: itemToPaperBrief(parent),
      attachmentKey: (item as any)?.isAttachment?.() ? (item as any).key : undefined,
      itemID: parent.id,
    };
  } catch (error) {
    Zotero.debug(`[ZRCopilot] lookupByItemID failed: ${String(error)}`);
    return null;
  }
}

/**
 * Read the active library view's selected items at the moment of the click.
 * Zotero 11 can have several windows and library tabs, so callers must not cache
 * this result or assume a single ZoteroPane.
 */
export async function getSelectedItemsSnapshot(): Promise<Array<{
  itemKey: string;
  itemID: number;
}>> {
  try {
    const pane = Zotero.getActiveZoteroPane?.() as any;
    const items: any[] = pane?.getSelectedItems?.() ?? [];
    const snapshot: Array<{ itemKey: string; itemID: number }> = [];
    for (const item of items) {
      if (item?.isRegularItem?.()) {
        snapshot.push({ itemKey: item.key, itemID: item.id });
      }
    }
    return snapshot;
  } catch (error) {
    Zotero.debug(`[ZRCopilot] getSelectedItemsSnapshot failed: ${String(error)}`);
    return [];
  }
}

export async function lookupByItemKey(itemKey: string): Promise<PaperLookup | null> {
  try {
    const libraryID = Zotero.Libraries.userLibraryID;
    const item = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, itemKey);
    if (!item) {
      return null;
    }
    await ensureItemLoaded(item);
    return {
      paper: itemToPaperBrief(item),
      itemID: item.id,
    };
  } catch (error) {
    Zotero.debug(`[ZRCopilot] lookupByItemKey failed: ${String(error)}`);
    return null;
  }
}

export async function openItemInLibrary(itemKey: string): Promise<void> {
  try {
    if (!itemKey) return;
    const pane = Zotero.getActiveZoteroPane?.() as any;
    if (pane?.selectItem && Zotero.Items) {
      const item = await Zotero.Items.getByLibraryAndKeyAsync(
        Zotero.Libraries.userLibraryID,
        itemKey,
      );
      if (item) {
        await pane.selectItem((item as any).id, true);
      }
    }
  } catch (error) {
    Zotero.debug(`[ZRCopilot] openItemInLibrary failed: ${String(error)}`);
  }
}

