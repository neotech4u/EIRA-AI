import {
  isValidHttpUrl,
  normalizeDoi,
  type DiscoveredPaper,
} from "../../core/discover";

function stripXml(text: string): string {
  return text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

export async function searchCrossref(
  query: string,
  options: { email?: string; limit?: number; signal?: AbortSignal } = {},
): Promise<DiscoveredPaper[]> {
  const params = new URLSearchParams({
    query,
    rows: String(Math.min(15, Math.max(1, options.limit ?? 8))),
    select:
      "DOI,title,author,published-print,published-online,issued,container-title,abstract,URL,type,is-referenced-by-count",
  });
  if (options.email?.trim()) {
    params.set("mailto", options.email.trim());
  }
  const response = await fetch(
    `https://api.crossref.org/works?${params.toString()}`,
    {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: options.signal,
    },
  );
  if (!response.ok) {
    throw new Error(`Crossref returned HTTP ${response.status}.`);
  }
  const payload = (await response.json()) as Record<string, any>;
  const items = Array.isArray(payload?.message?.items)
    ? payload.message.items
    : [];
  return items
    .map((item: any): DiscoveredPaper | null => {
      const title = Array.isArray(item?.title)
        ? String(item.title[0] ?? "").trim()
        : String(item?.title ?? "").trim();
      if (!title) return null;
      const doi = normalizeDoi(item?.DOI);
      const dateParts =
        item?.issued?.["date-parts"]?.[0] ??
        item?.["published-print"]?.["date-parts"]?.[0] ??
        item?.["published-online"]?.["date-parts"]?.[0];
      const year = dateParts?.[0] ? String(dateParts[0]) : "";
      const venue = Array.isArray(item?.["container-title"])
        ? String(item["container-title"][0] ?? "").trim()
        : "";
      const creators = Array.isArray(item?.author)
        ? item.author
            .map((a: any) =>
              [a?.given, a?.family].filter(Boolean).join(" ").trim(),
            )
            .filter(Boolean)
        : [];
      const rawUrl = String(item?.URL ?? (doi ? `https://doi.org/${doi}` : ""));
      const rawType = String(item?.type ?? "").toLowerCase();
      const itemType: DiscoveredPaper["itemType"] = rawType.includes("posted")
        ? "preprint"
        : rawType.includes("proceeding")
          ? "conferencePaper"
          : "journalArticle";

      return {
        id: `crossref:${doi || title}`,
        source: "crossref",
        title,
        creators,
        year,
        venue,
        abstract: item?.abstract ? stripXml(String(item.abstract)) : "",
        doi,
        url: isValidHttpUrl(rawUrl) ? rawUrl : "",
        oaPdfUrl: null,
        citationCount:
          typeof item?.["is-referenced-by-count"] === "number"
            ? item["is-referenced-by-count"]
            : null,
        itemType,
        inLibrary: false,
      };
    })
    .filter((paper: DiscoveredPaper | null): paper is DiscoveredPaper => paper !== null);
}
