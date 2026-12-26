import {
  isValidPdfBytes,
  normalizeDoi,
  normalizeTitle,
  type DiscoveredPaper,
  type LibraryIndex,
} from "../core/discover";

const MAX_PDF_BYTES = 40 * 1024 * 1024; // 40 MB safety cap

function splitCreatorName(fullName: string): {
  firstName: string;
  lastName: string;
  creatorType: "author";
} {
  const cleaned = fullName.trim();
  const commaIdx = cleaned.indexOf(",");
  if (commaIdx !== -1) {
    return {
      lastName: cleaned.slice(0, commaIdx).trim(),
      firstName: cleaned.slice(commaIdx + 1).trim(),
      creatorType: "author",
    };
  }
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length <= 1) {
    return { firstName: "", lastName: cleaned, creatorType: "author" };
  }
  return {
    firstName: parts.slice(0, -1).join(" "),
    lastName: parts[parts.length - 1],
    creatorType: "author",
  };
}

/** Build a DOI + normalized-title index of regular items in the user library. */
export async function buildLibraryIndex(): Promise<LibraryIndex> {
  const dois = new Map<string, string>();
  const titles = new Map<string, string>();
  const libraryID = Zotero.Libraries.userLibraryID;
  const search = new Zotero.Search({ libraryID }) as any;
  search.addCondition("itemType", "isNot", "attachment");
  search.addCondition("itemType", "isNot", "note");
  search.addCondition("itemType", "isNot", "annotation");
  const ids: number[] = await search.search();
  if (!ids?.length) {
    return { dois, titles };
  }
  const items = ((await Zotero.Items.getAsync(ids)) ?? []) as any[];
  for (const item of items) {
    if (!item || !item.isRegularItem?.() || item.deleted) continue;
    try {
      if (typeof item.loadDataType === "function") {
        await item.loadDataType("itemData");
      }
      const key = String(item.key ?? "");
      const doi = normalizeDoi(String(item.getField("DOI") ?? ""));
      const title = normalizeTitle(String(item.getField("title") ?? ""));
      if (doi && !dois.has(doi)) dois.set(doi, key);
      if (title && !titles.has(title)) titles.set(title, key);
    } catch {
      // Skip items without readable DOI/title fields.
    }
  }
  return { dois, titles };
}

async function attachOpenAccessPdf(
  parentItemID: number,
  pdfUrl: string,
  title: string,
  signal?: AbortSignal,
): Promise<{ attached: boolean; note?: string }> {
  if (!/^https:\/\//i.test(pdfUrl)) {
    return { attached: false, note: "Skipped non-HTTPS PDF link." };
  }
  try {
    const response = await fetch(pdfUrl, {
      method: "GET",
      redirect: "follow",
      signal,
    });
    if (!response.ok) {
      return {
        attached: false,
        note: `Metadata saved (PDF download returned HTTP ${response.status}).`,
      };
    }
    const contentLength = Number(response.headers.get("content-length") || 0);
    if (contentLength > MAX_PDF_BYTES) {
      return {
        attached: false,
        note: "Metadata saved (open-access PDF exceeded the 40 MB limit).",
      };
    }
    const buffer = await response.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    if (bytes.byteLength > MAX_PDF_BYTES) {
      return {
        attached: false,
        note: "Metadata saved (open-access PDF exceeded the 40 MB limit).",
      };
    }
    if (!isValidPdfBytes(bytes)) {
      return {
        attached: false,
        note: "Metadata saved (link did not return a valid PDF file).",
      };
    }

    const safeName =
      title
        .replace(/[^a-zA-Z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 60) || "paper";
    const tempDir = PathUtils.join(Zotero.getTempDirectory().path, "eira-ai");
    await IOUtils.makeDirectory(tempDir, { ignoreExisting: true });
    const tempFile = PathUtils.join(tempDir, `${safeName}-${Date.now()}.pdf`);
    await IOUtils.write(tempFile, bytes);
    try {
      await Zotero.Attachments.importFromFile({
        file: tempFile,
        parentItemID,
        title: "Open Access PDF",
      });
    } finally {
      try {
        await IOUtils.remove(tempFile, { ignoreAbsent: true });
      } catch {
        // Best-effort cleanup of temp PDF.
      }
    }
    return { attached: true };
  } catch (error) {
    Zotero.debug(`[ZRCopilot] OA PDF attach failed: ${String(error)}`);
    return {
      attached: false,
      note: "Metadata saved (could not download the open-access PDF).",
    };
  }
}

export interface ImportResult {
  itemKey: string;
  duplicate: boolean;
  pdfAttached: boolean;
  message: string;
}

/**
 * Create a real Zotero item from a verified scholarly-database record and
 * optionally attach its legal open-access PDF.
 */
export async function importDiscoveredPaper(
  paper: DiscoveredPaper,
  options: { downloadPdf?: boolean; signal?: AbortSignal } = {},
): Promise<ImportResult> {
  const index = await buildLibraryIndex();
  const doiKey = normalizeDoi(paper.doi);
  const titleKey = normalizeTitle(paper.title);
  const existingKey =
    (doiKey && index.dois.get(doiKey)) ||
    (titleKey && index.titles.get(titleKey)) ||
    undefined;
  if (existingKey) {
    return {
      itemKey: existingKey,
      duplicate: true,
      pdfAttached: false,
      message: "Already in your library — skipped duplicate.",
    };
  }

  const item = new Zotero.Item(paper.itemType || "journalArticle") as any;
  item.libraryID = Zotero.Libraries.userLibraryID;
  item.setField("title", paper.title);
  if (paper.year) item.setField("date", paper.year);
  if (paper.abstract) item.setField("abstractNote", paper.abstract);
  if (paper.url) item.setField("url", paper.url);
  if (paper.doi) {
    try {
      item.setField("DOI", paper.doi);
    } catch {
      // Preprint item types may not always expose DOI directly.
    }
  }
  if (paper.venue) {
    const venueField =
      paper.itemType === "conferencePaper"
        ? "proceedingsTitle"
        : paper.itemType === "preprint"
          ? "repository"
          : "publicationTitle";
    try {
      item.setField(venueField, paper.venue);
    } catch {
      // Ignore unsupported venue field.
    }
  }
  if (paper.creators.length) {
    item.setCreators(paper.creators.slice(0, 30).map(splitCreatorName));
  }
  const itemID = Number(await item.saveTx());

  if (options.downloadPdf !== false && paper.oaPdfUrl) {
    const pdf = await attachOpenAccessPdf(
      itemID,
      paper.oaPdfUrl,
      paper.title,
      options.signal,
    );
    return {
      itemKey: String(item.key),
      duplicate: false,
      pdfAttached: pdf.attached,
      message: pdf.attached
        ? "Added with open-access PDF."
        : (pdf.note ?? "Added metadata only."),
    };
  }

  return {
    itemKey: String(item.key),
    duplicate: false,
    pdfAttached: false,
    message: paper.oaPdfUrl
      ? "Added metadata only."
      : "Added metadata only (no open-access PDF available).",
  };
}
