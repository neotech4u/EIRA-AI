import { createProvider, friendlyError, validateProviderConfig } from "../ai";
import { validateSchema } from "../ai/json";
import {
  applyRerank,
  markAlreadyInLibrary,
  mergeAndDedupePapers,
  QUERY_PLAN_SCHEMA,
  RERANK_SCHEMA,
  type DiscoveredPaper,
} from "../core/discover";
import { getPref } from "../utils/prefs";
import {
  createAbortController,
  type AbortControllerLike,
} from "../utils/runtime";
import {
  buildLibraryIndex,
  importDiscoveredPaper,
} from "../zotero/importer";
import { loadProviderConfig } from "../zotero/providerConfig";
import { searchArxiv } from "./sources/arxiv";
import { searchCrossref } from "./sources/crossref";
import { searchOpenAlex } from "./sources/openalex";
import { lookupUnpaywallPdf } from "./sources/unpaywall";

export interface DiscoveryState {
  query: string;
  useAiAssist: boolean;
  busy: boolean;
  status: string | null;
  error: string | null;
  expandedQueries: string[];
  results: DiscoveredPaper[];
  importingIds: string[];
  sourceErrors: string[];
}

class DiscoveryService {
  private state: DiscoveryState = {
    query: "",
    useAiAssist: true,
    busy: false,
    status: null,
    error: null,
    expandedQueries: [],
    results: [],
    importingIds: [],
    sourceErrors: [],
  };

  private listeners = new Set<() => void>();
  private abortController: AbortControllerLike | null = null;

  getSnapshot = (): DiscoveryState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(patch: Partial<DiscoveryState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        Zotero.debug(`[ZRCopilot] Discovery UI listener failed: ${String(error)}`);
      }
    }
  }

  setQuery(query: string): void {
    this.set({ query });
  }

  setUseAiAssist(useAiAssist: boolean): void {
    this.set({ useAiAssist });
  }

  cancel(): void {
    this.abortController?.abort();
  }

  async search(): Promise<void> {
    if (this.state.busy) return;
    const rawQuery = this.state.query.trim();
    if (!rawQuery) {
      this.set({ error: "Enter a topic, keywords, or research question first." });
      return;
    }

    const useOpenAlex = getPref("discoverUseOpenAlex") !== false;
    const useCrossref = getPref("discoverUseCrossref") !== false;
    const useArxiv = getPref("discoverUseArxiv") !== false;
    const email = String(getPref("discoverEmail") || "").trim();

    if (!useOpenAlex && !useCrossref && !useArxiv) {
      this.set({ error: "Enable at least one database source in Settings." });
      return;
    }

    const controller = createAbortController();
    this.abortController = controller;
    this.set({
      busy: true,
      error: null,
      sourceErrors: [],
      expandedQueries: [],
      results: [],
      status: "Preparing scholarly search…",
    });

    try {
      let queries = [rawQuery];
      let aiProvider = null;

      if (this.state.useAiAssist) {
        try {
          const rawConfig = await loadProviderConfig();
          const validated = validateProviderConfig(rawConfig);
          if (validated.provider !== "mock") {
            aiProvider = createProvider(validated);
            this.set({ status: "Expanding query with AI…" });
            const plan = await aiProvider.generateStructured({
              system: [
                "You turn a researcher's question into 2 concise scholarly database search queries.",
                "Return short keyword phrases suitable for OpenAlex, Crossref, and arXiv. Do not invent citations.",
              ].join("\n"),
              user: rawQuery,
              schema: QUERY_PLAN_SCHEMA,
              schemaName: "query_plan",
              signal: controller.signal,
              maxOutputTokens: 200,
            });
            if (validateSchema(plan, QUERY_PLAN_SCHEMA).length === 0) {
              const generated = ((plan as { queries: string[] }).queries ?? [])
                .map((q) => String(q).trim())
                .filter(Boolean)
                .slice(0, 2);
              if (generated.length > 0) {
                queries = generated;
              }
            }
          }
        } catch (error) {
          if (controller.signal.aborted) throw error;
          // Graceful fallback: always run the user's raw query directly.
          aiProvider = null;
        }
      }

      if (controller.signal.aborted) {
        this.set({ status: "Search cancelled." });
        return;
      }

      const activeSources = [
        useOpenAlex ? "OpenAlex" : null,
        useCrossref ? "Crossref" : null,
        useArxiv ? "arXiv" : null,
      ].filter(Boolean);
      this.set({
        expandedQueries: queries,
        status: `Searching ${activeSources.join(", ")}…`,
      });

      const tasks: Array<Promise<{ source: string; papers: DiscoveredPaper[] }>> = [];
      for (const q of queries) {
        if (useOpenAlex) {
          tasks.push(
            searchOpenAlex(q, {
              email,
              limit: 8,
              signal: controller.signal,
            }).then((papers) => ({ source: "OpenAlex", papers })),
          );
        }
        if (useCrossref) {
          tasks.push(
            searchCrossref(q, {
              email,
              limit: 6,
              signal: controller.signal,
            }).then((papers) => ({ source: "Crossref", papers })),
          );
        }
        if (useArxiv) {
          tasks.push(
            searchArxiv(q, {
              limit: 6,
              signal: controller.signal,
            }).then((papers) => ({ source: "arXiv", papers })),
          );
        }
      }

      const settled = await Promise.allSettled(tasks);
      const collected: DiscoveredPaper[] = [];
      const sourceErrors: string[] = [];
      for (const outcome of settled) {
        if (outcome.status === "fulfilled") {
          collected.push(...outcome.value.papers);
        } else {
          sourceErrors.push(friendlyError(outcome.reason));
        }
      }

      if (controller.signal.aborted) {
        this.set({ status: "Search cancelled." });
        return;
      }

      let merged = mergeAndDedupePapers(collected).slice(0, 24);
      if (!merged.length) {
        this.set({
          results: [],
          sourceErrors,
          status: "No papers found. Try broader keywords.",
        });
        return;
      }

      // Check library duplicates before presenting results.
      this.set({ status: "Checking duplicates in your library…" });
      try {
        const index = await buildLibraryIndex();
        merged = markAlreadyInLibrary(merged, index);
      } catch (error) {
        Zotero.debug(`[ZRCopilot] buildLibraryIndex failed: ${String(error)}`);
      }

      // Optional Unpaywall OA PDF lookup when contact email is configured.
      if (email) {
        const candidates = merged.filter((p) => !p.oaPdfUrl && p.doi).slice(0, 5);
        await Promise.all(
          candidates.map(async (paper) => {
            const pdf = await lookupUnpaywallPdf(
              paper.doi,
              email,
              controller.signal,
            );
            if (pdf) paper.oaPdfUrl = pdf;
          }),
        );
      }

      // Optional AI rerank & one-line relevance note (never invents papers).
      if (aiProvider && merged.length > 1) {
        try {
          this.set({ status: "Ranking results for relevance…" });
          const summaryList = merged.slice(0, 20).map((paper) => ({
            id: paper.id,
            title: paper.title,
            year: paper.year,
            abstract: paper.abstract.slice(0, 280),
          }));
          const reranked = await aiProvider.generateStructured({
            system: [
              "You rank real scholarly search results for relevance to the user's question.",
              "Return only IDs from the provided list, ordered most relevant first, with a short one-line reason for each.",
            ].join("\n"),
            user: JSON.stringify({ question: rawQuery, results: summaryList }),
            schema: RERANK_SCHEMA,
            schemaName: "rerank_papers",
            signal: controller.signal,
            maxOutputTokens: 600,
          });
          if (validateSchema(reranked, RERANK_SCHEMA).length === 0) {
            merged = applyRerank(
              merged,
              (reranked as { ranked: Array<{ id: string; reason: string }> })
                .ranked,
            );
          }
        } catch {
          // Keep original database ordering if reranking fails.
        }
      }

      this.set({
        results: merged,
        sourceErrors,
        status: `Found ${merged.length} verified result(s).`,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        this.set({ status: "Search cancelled." });
      } else {
        this.set({ error: friendlyError(error), status: null });
      }
    } finally {
      if (this.abortController === controller) {
        this.abortController = null;
      }
      this.set({ busy: false });
    }
  }

  async importPaper(paperId: string, downloadPdf = true): Promise<void> {
    const paper = this.state.results.find((item) => item.id === paperId);
    if (!paper || this.state.importingIds.includes(paperId)) return;
    this.set({
      importingIds: [...this.state.importingIds, paperId],
      error: null,
      status: `Adding "${paper.title}" to library…`,
    });
    try {
      const result = await importDiscoveredPaper(paper, { downloadPdf });
      this.set({
        results: this.state.results.map((item) =>
          item.id === paperId
            ? {
                ...item,
                inLibrary: true,
                libraryItemKey: result.itemKey,
                importedItemKey: result.itemKey,
              }
            : item,
        ),
        status: `"${paper.title}": ${result.message}`,
      });
    } catch (error) {
      this.set({
        error: `Could not import paper: ${friendlyError(error)}`,
        status: null,
      });
    } finally {
      this.set({
        importingIds: this.state.importingIds.filter((id) => id !== paperId),
      });
    }
  }
}

export const discoveryService = new DiscoveryService();
