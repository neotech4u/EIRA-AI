/** List unique manual tags already used in the user's primary library. */
export async function listExistingLibraryTags(limit = 150): Promise<string[]> {
  try {
    const libraryID = Zotero.Libraries.userLibraryID;
    const rawTags = await (Zotero.Tags as any).getAll?.(libraryID);
    const seen = new Set<string>();
    const out: string[] = [];
    for (const entry of rawTags ?? []) {
      const name = typeof entry === "string" ? entry : String(entry?.tag ?? "");
      const trimmed = name.trim();
      if (!trimmed) continue;
      const lower = trimmed.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      out.push(trimmed);
      if (out.length >= limit) break;
    }
    return out;
  } catch (error) {
    Zotero.debug(`[ZRCopilot] listExistingLibraryTags failed: ${String(error)}`);
    return [];
  }
}

/**
 * Add manual tags (type 0) to an item, leaving automatic tags untouched.
 * Returns only the tags that were newly added (for clean Undo).
 */
export async function addManualTagsToItem(
  itemKey: string,
  tags: string[],
): Promise<string[]> {
  if (!tags.length) return [];
  const libraryID = Zotero.Libraries.userLibraryID;
  const item = (await Zotero.Items.getByLibraryAndKeyAsync(
    libraryID,
    itemKey,
  )) as any;
  if (!item) {
    throw new Error("The item is no longer in your library.");
  }
  if (typeof item.loadDataType === "function") {
    await item.loadDataType("tags");
  }
  const existingLower = new Set<string>(
    (item.getTags?.() ?? []).map((t: { tag: string }) =>
      String(t.tag ?? "").toLowerCase(),
    ),
  );
  const added: string[] = [];
  for (const tag of tags) {
    const trimmed = tag.trim();
    if (!trimmed) continue;
    if (existingLower.has(trimmed.toLowerCase())) continue;
    item.addTag(trimmed, 0);
    existingLower.add(trimmed.toLowerCase());
    added.push(trimmed);
  }
  if (added.length > 0) {
    await item.saveTx();
  }
  return added;
}

/** Remove only tags previously added by EIRA AI. */
export async function removeManualTagsFromItem(
  itemKey: string,
  tags: string[],
): Promise<void> {
  if (!tags.length) return;
  const libraryID = Zotero.Libraries.userLibraryID;
  const item = (await Zotero.Items.getByLibraryAndKeyAsync(
    libraryID,
    itemKey,
  )) as any;
  if (!item) return;
  if (typeof item.loadDataType === "function") {
    await item.loadDataType("tags");
  }
  let changed = false;
  for (const tag of tags) {
    if (item.hasTag?.(tag)) {
      item.removeTag(tag);
      changed = true;
    }
  }
  if (changed) {
    await item.saveTx();
  }
}
