import type { CollectionNode } from "../core/organizer";

/** List all collections in the user's primary library with full slash paths. */
export async function listUserCollections(): Promise<CollectionNode[]> {
  const libraryID = Zotero.Libraries.userLibraryID;
  const raw = (Zotero.Collections.getByLibrary(libraryID, true) ?? []) as any[];
  const byId = new Map<number, any>();
  for (const col of raw) {
    if (col && typeof col.id === "number") {
      byId.set(col.id, col);
    }
  }

  const buildPath = (col: any): string => {
    const parts: string[] = [];
    const visited = new Set<number>();
    let current = col;
    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      parts.unshift(String(current.name ?? "").trim());
      current = current.parentID ? byId.get(current.parentID) : undefined;
    }
    return parts.filter(Boolean).join(" / ");
  };

  return raw
    .filter((col) => col && !col.deleted && col.name)
    .map((col) => ({
      key: String(col.key ?? ""),
      id: Number(col.id),
      name: String(col.name ?? "").trim(),
      path: buildPath(col),
      parentKey: col.parentID ? String(byId.get(col.parentID)?.key ?? "") : undefined,
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

export async function resolveCollectionByPath(
  path: string,
): Promise<CollectionNode | null> {
  const target = path.toLowerCase().trim();
  if (!target) return null;
  const collections = await listUserCollections();
  return (
    collections.find((col) => col.path.toLowerCase().trim() === target) ?? null
  );
}

export async function createCollectionByPath(
  parentPath: string | null,
  name: string,
): Promise<CollectionNode> {
  const trimmedName = name.trim();
  if (!trimmedName) {
    throw new Error("Collection name cannot be empty.");
  }
  const libraryID = Zotero.Libraries.userLibraryID;
  let parentID: number | undefined;
  if (parentPath) {
    const parent = await resolveCollectionByPath(parentPath);
    if (parent) {
      parentID = parent.id;
    }
  }
  const col = new Zotero.Collection() as any;
  col.libraryID = libraryID;
  col.name = trimmedName;
  if (parentID) {
    col.parentID = parentID;
  }
  await col.saveTx();
  const fullPath = parentPath ? `${parentPath} / ${trimmedName}` : trimmedName;
  return {
    key: String(col.key),
    id: Number(col.id),
    name: trimmedName,
    path: fullPath,
    parentKey: parentPath ? (await resolveCollectionByPath(parentPath))?.key : undefined,
  };
}

export async function addItemToCollection(
  itemKey: string,
  collectionKey: string,
): Promise<boolean> {
  const libraryID = Zotero.Libraries.userLibraryID;
  const item = (await Zotero.Items.getByLibraryAndKeyAsync(
    libraryID,
    itemKey,
  )) as any;
  if (!item) {
    throw new Error("The item is no longer in your library.");
  }
  const col = Zotero.Collections.getByLibraryAndKey(libraryID, collectionKey) as any;
  if (!col) {
    throw new Error("The target collection no longer exists.");
  }
  if (typeof item.loadDataType === "function") {
    await item.loadDataType("collections");
  }
  const existingIDs: number[] = item.getCollections?.() ?? [];
  if (existingIDs.includes(col.id)) {
    return false;
  }
  item.addToCollection(col.id);
  await item.saveTx();
  return true;
}

export async function removeItemFromCollection(
  itemKey: string,
  collectionKey: string,
): Promise<void> {
  const libraryID = Zotero.Libraries.userLibraryID;
  const item = (await Zotero.Items.getByLibraryAndKeyAsync(
    libraryID,
    itemKey,
  )) as any;
  if (!item) return;
  const col = Zotero.Collections.getByLibraryAndKey(libraryID, collectionKey) as any;
  if (!col) return;
  if (typeof item.loadDataType === "function") {
    await item.loadDataType("collections");
  }
  const existingIDs: number[] = item.getCollections?.() ?? [];
  if (!existingIDs.includes(col.id)) return;
  item.removeFromCollection(col.id);
  await item.saveTx();
}
