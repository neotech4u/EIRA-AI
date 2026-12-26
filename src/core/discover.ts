import type { JsonSchema } from "../ai/json";

export type DiscoverySource = "openalex" | "crossref" | "arxiv";

export interface DiscoveredPaper {
  id: string;
  source: DiscoverySource;
  title: string;
  creators: string[];
  year: string;
  venue: string;
  abstract: string;
  doi: string;
  url: string;
  oaPdfUrl: string | null;
  citationCount: number | null;
  itemType: "journalArticle" | "preprint" | "conferencePaper";
  inLibrary: boolean;
  libraryItemKey?: string;
  whyRelevant?: string;
  importedItemKey?: string;
}

export interface LibraryIndex {
  dois: Map<string, string>;
  titles: Map<string, string>;
}

export const QUERY_PLAN_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["queries"],
  properties: {
    queries: {
      type: "array",
      items: { type: "string" },
    },
  },
};

export const RERANK_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["ranked"],
  properties: {
    ranked: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "reason"],
        properties: {
          id: { type: "string" },
          reason: { type: "string" },
        },
      },
    },
  },
};

export function normalizeDoi(raw: string | undefined | null): string {
  if (!raw) return "";
  return raw
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .trim()
    .toLowerCase();
}

export function normalizeTitle(raw: string | undefined | null): string {
  if (!raw) return "";
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function isValidHttpUrl(raw: string | undefined | null): boolean {
  if (!raw) return false;
  return /^https?:\/\/\S+$/i.test(raw.trim());
}

/** Reconstruct plain-text abstract from OpenAlex's abstract_inverted_index. */
export function reconstructOpenAlexAbstract(
  inverted: Record<string, number[]> | undefined | null,
): string {
  if (!inverted || typeof inverted !== "object") return "";
  const words: string[] = [];
  for (const [word, positions] of Object.entries(inverted)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (typeof pos === "number" && pos >= 0 && pos < 5000) {
        words[pos] = word;
      }
    }
  }
  return words.filter((w) => typeof w === "string").join(" ").trim();
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function xmlTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i");
  const match = re.exec(block);
  return match ? decodeXmlEntities(match[1].replace(/\s+/g, " ").trim()) : "";
}

/** Pure parser for arXiv Atom XML feeds so it can be unit-tested in Node. */
export function parseArxivAtomXml(xml: string): DiscoveredPaper[] {
  const results: DiscoveredPaper[] = [];
  const entries = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? [];
  for (const entry of entries) {
    const rawId = xmlTag(entry, "id");
    const title = xmlTag(entry, "title");
    if (!title) continue;
    const summary = xmlTag(entry, "summary");
    const published = xmlTag(entry, "published");
    const yearMatch = /\b(19|20)\d{2}\b/.exec(published);
    const doi = normalizeDoi(xmlTag(entry, "arxiv:doi"));
    const creators = [...entry.matchAll(/<name>([\s\S]*?)<\/name>/gi)]
      .map((m) => decodeXmlEntities(m[1].replace(/\s+/g, " ").trim()))
      .filter(Boolean);

    let pdfUrl: string | null = null;
    const pdfLink =
      /<link[^>]*title=["']pdf["'][^>]*href=["']([^"']+)["'][^>]*\/?>/i.exec(
        entry,
      ) ??
      /<link[^>]*type=["']application\/pdf["'][^>]*href=["']([^"']+)["'][^>]*\/?>/i.exec(
        entry,
      );
    if (pdfLink?.[1]) {
      const candidate = decodeXmlEntities(pdfLink[1].trim()).replace(
        /^http:\/\//i,
        "https://",
      );
      if (isValidHttpUrl(candidate)) pdfUrl = candidate;
    } else if (rawId) {
      const arxivIdMatch = /\/abs\/([^?\s]+)/i.exec(rawId);
      if (arxivIdMatch?.[1]) {
        pdfUrl = `https://arxiv.org/pdf/${arxivIdMatch[1]}.pdf`;
      }
    }

    const url = rawId.replace(/^http:\/\//i, "https://");
    results.push({
      id: `arxiv:${doi || rawId || normalizeTitle(title)}`,
      source: "arxiv",
      title,
      creators,
      year: yearMatch ? yearMatch[0] : "",
      venue: "arXiv",
      abstract: summary,
      doi,
      url: isValidHttpUrl(url) ? url : pdfUrl || "",
      oaPdfUrl: pdfUrl,
      citationCount: null,
      itemType: "preprint",
      inLibrary: false,
    });
  }
  return results;
}

/** Merge records from multiple scholarly databases, preferring richest metadata. */
export function mergeAndDedupePapers(
  papers: DiscoveredPaper[],
): DiscoveredPaper[] {
  const merged: DiscoveredPaper[] = [];
  const byDoi = new Map<string, number>();
  const byTitle = new Map<string, number>();

  for (const paper of papers) {
    const titleKey = normalizeTitle(paper.title);
    if (!titleKey) continue;
    const doiKey = normalizeDoi(paper.doi);

    let existingIndex = -1;
    if (doiKey && byDoi.has(doiKey)) {
      existingIndex = byDoi.get(doiKey)!;
    } else if (byTitle.has(titleKey)) {
      existingIndex = byTitle.get(titleKey)!;
    }

    if (existingIndex === -1) {
      const index = merged.length;
      merged.push({ ...paper, doi: doiKey });
      if (doiKey) byDoi.set(doiKey, index);
      byTitle.set(titleKey, index);
      continue;
    }

    const current = merged[existingIndex];
    if (!current.doi && doiKey) {
      current.doi = doiKey;
      byDoi.set(doiKey, existingIndex);
    }
    if (paper.abstract.length > current.abstract.length) {
      current.abstract = paper.abstract;
    }
    if (!current.oaPdfUrl && paper.oaPdfUrl) {
      current.oaPdfUrl = paper.oaPdfUrl;
    }
    if (!current.venue && paper.venue) {
      current.venue = paper.venue;
    }
    if (!current.year && paper.year) {
      current.year = paper.year;
    }
    if (paper.creators.length > current.creators.length) {
      current.creators = paper.creators;
    }
    if (
      paper.citationCount !== null &&
      (current.citationCount === null ||
        paper.citationCount > current.citationCount)
    ) {
      current.citationCount = paper.citationCount;
    }
    if (!current.url && paper.url) {
      current.url = paper.url;
    }
  }

  return merged;
}

export function markAlreadyInLibrary(
  papers: DiscoveredPaper[],
  index: LibraryIndex,
): DiscoveredPaper[] {
  return papers.map((paper) => {
    const doiKey = normalizeDoi(paper.doi);
    const titleKey = normalizeTitle(paper.title);
    const matchedKey =
      (doiKey && index.dois.get(doiKey)) ||
      (titleKey && index.titles.get(titleKey)) ||
      undefined;
    return matchedKey
      ? { ...paper, inLibrary: true, libraryItemKey: matchedKey }
      : { ...paper, inLibrary: false, libraryItemKey: undefined };
  });
}

/** Verify downloaded bytes actually begin with the %PDF- magic header. */
export function isValidPdfBytes(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 5) return false;
  return (
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

export function applyRerank(
  papers: DiscoveredPaper[],
  ranked: Array<{ id: string; reason: string }>,
): DiscoveredPaper[] {
  const byId = new Map(papers.map((paper) => [paper.id, paper]));
  const result: DiscoveredPaper[] = [];
  const used = new Set<string>();
  for (const entry of ranked) {
    const paper = byId.get(entry.id);
    if (!paper || used.has(paper.id)) continue;
    used.add(paper.id);
    result.push({
      ...paper,
      whyRelevant: String(entry.reason ?? "").trim().slice(0, 200),
    });
  }
  for (const paper of papers) {
    if (!used.has(paper.id)) {
      result.push(paper);
    }
  }
  return result;
}
