import {
  isValidHttpUrl,
  normalizeDoi,
  reconstructOpenAlexAbstract,
  type DiscoveredPaper,
} from "../../core/discover";

export async function searchOpenAlex(
  query: string,
  options: { email?: string; limit?: number; signal?: AbortSignal } = {},
): Promise<DiscoveredPaper[]> {
  const params = new URLSearchParams({
    search: query,
    "per-page": String(Math.min(20, Math.max(1, options.limit ?? 10))),
    select:
      "id,title,publication_year,doi,authorships,primary_location,best_oa_location,open_access,abstract_inverted_index,cited_by_count,type",
  });
  if (options.email?.trim()) {
    params.set("mailto", options.email.trim());
  }
  const response = await fetch(
    `https://api.openalex.org/works?${params.toString()}`,
    {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: options.signal,
    },
  );
  if (!response.ok) {
    throw new Error(`OpenAlex returned HTTP ${response.status}.`);
  }
  const payload = (await response.json()) as Record<string, any>;
  const works = Array.isArray(payload.results) ? payload.results : [];
  return works
    .map((work: any): DiscoveredPaper | null => {
      const title = String(work?.title ?? "").trim();
      if (!title) return null;
      const doi = normalizeDoi(work?.doi);
      const bestOaPdf = String(work?.best_oa_location?.pdf_url ?? "").trim();
      const primaryPdf = String(work?.primary_location?.pdf_url ?? "").trim();
      const oaUrl = String(work?.open_access?.oa_url ?? "").trim();
      const candidatePdf =
        (isValidHttpUrl(bestOaPdf) && bestOaPdf) ||
        (isValidHttpUrl(primaryPdf) && primaryPdf) ||
        (oaUrl.toLowerCase().endsWith(".pdf") && isValidHttpUrl(oaUrl) ? oaUrl : "");
      const landingUrl = String(
        work?.primary_location?.landing_page_url ??
          (doi ? `https://doi.org/${doi}` : work?.id ?? ""),
      ).trim();
      const venue = String(
        work?.primary_location?.source?.display_name ?? "",
      ).trim();
      const authors = Array.isArray(work?.authorships)
        ? work.authorships
            .map((a: any) => String(a?.author?.display_name ?? "").trim())
            .filter(Boolean)
        : [];
      const rawType = String(work?.type ?? "").toLowerCase();
      const itemType: DiscoveredPaper["itemType"] = rawType.includes("preprint")
        ? "preprint"
        : rawType.includes("proceeding") || rawType.includes("conference")
          ? "conferencePaper"
          : "journalArticle";

      return {
        id: `openalex:${doi || work?.id || title}`,
        source: "openalex",
        title,
        creators: authors,
        year: work?.publication_year ? String(work.publication_year) : "",
        venue,
        abstract: reconstructOpenAlexAbstract(work?.abstract_inverted_index),
        doi,
        url: isValidHttpUrl(landingUrl) ? landingUrl : "",
        oaPdfUrl: candidatePdf ? candidatePdf.replace(/^http:\/\//i, "https://") : null,
        citationCount:
          typeof work?.cited_by_count === "number" ? work.cited_by_count : null,
        itemType,
        inLibrary: false,
      };
    })
    .filter((paper: DiscoveredPaper | null): paper is DiscoveredPaper => paper !== null);
}
