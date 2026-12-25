import { escapeHtml, renderMarkdown } from "../core/markdown";

/**
 * Save a question + answer as a Zotero note. When parentItemKey is given and
 * resolves, the note becomes a child note of that paper; otherwise it is a
 * standalone note in the user's library.
 */
export async function saveAnswerAsNote(options: {
  question: string;
  answer: string;
  parentItemKey?: string;
  providerLabel?: string;
}): Promise<{ noteID: number; childOfTitle?: string }> {
  const note = new Zotero.Item("note") as any;
  note.libraryID = Zotero.Libraries.userLibraryID;

  let childOfTitle: string | undefined;
  if (options.parentItemKey) {
    try {
      const parent = await Zotero.Items.getByLibraryAndKeyAsync(
        Zotero.Libraries.userLibraryID,
        options.parentItemKey,
      );
      if (parent) {
        note.parentItemID = (parent as any).id;
        childOfTitle = String((parent as any).getField("title") ?? "");
      }
    } catch (error) {
      Zotero.debug(`[ZRCopilot] Could not resolve parent note item: ${String(error)}`);
    }
  }

  const meta = [
    "Saved by EIRA AI",
    new Date().toLocaleString(),
    options.providerLabel ? `Provider: ${options.providerLabel}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  note.setNote(
    [
      `<h1>${escapeHtml(options.question.trim() || "Research question")}</h1>`,
      `<p><em>${escapeHtml(meta)}</em></p>`,
      renderMarkdown(options.answer),
    ].join("\n"),
  );
  const id = await note.saveTx();
  return { noteID: Number(id ?? note.id), childOfTitle };
}
