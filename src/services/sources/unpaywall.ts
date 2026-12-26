import { isValidHttpUrl, normalizeDoi } from "../../core/discover";

/** Look up a legal open-access PDF URL via Unpaywall (requires contact email). */
export async function lookupUnpaywallPdf(
  doi: string,
  email: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const normalized = normalizeDoi(doi);
  const contact = email.trim();
  if (!normalized || !contact) return null;
  try {
    const response = await fetch(
      `https://api.unpaywall.org/v2/${encodeURIComponent(normalized)}?email=${encodeURIComponent(contact)}`,
      {
        method: "GET",
        headers: { Accept: "application/json" },
        signal,
      },
    );
    if (!response.ok) return null;
    const payload = (await response.json()) as Record<string, any>;
    const pdf = String(
      payload?.best_oa_location?.url_for_pdf ?? "",
    ).trim();
    if (!pdf || !isValidHttpUrl(pdf)) return null;
    return pdf.replace(/^http:\/\//i, "https://");
  } catch {
    return null;
  }
}
