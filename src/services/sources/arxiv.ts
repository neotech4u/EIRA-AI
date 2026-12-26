import { parseArxivAtomXml, type DiscoveredPaper } from "../../core/discover";

export async function searchArxiv(
  query: string,
  options: { limit?: number; signal?: AbortSignal } = {},
): Promise<DiscoveredPaper[]> {
  const maxResults = Math.min(15, Math.max(1, options.limit ?? 8));
  const params = new URLSearchParams({
    search_query: `all:${query}`,
    start: "0",
    max_results: String(maxResults),
    sortBy: "relevance",
    sortOrder: "descending",
  });
  const response = await fetch(
    `https://export.arxiv.org/api/query?${params.toString()}`,
    {
      method: "GET",
      headers: { Accept: "application/atom+xml" },
      signal: options.signal,
    },
  );
  if (!response.ok) {
    throw new Error(`arXiv returned HTTP ${response.status}.`);
  }
  const xml = await response.text();
  return parseArxivAtomXml(xml);
}
