import { createProvider, friendlyError, validateProviderConfig } from "../ai";
import {
  buildOrganizerPrompt,
  DEFAULT_ORGANIZER_CONFIG,
  ORGANIZER_SCHEMA,
  validateClassification,
  type CollectionNode,
  type OrganizerConfig,
  type OrganizerMode,
  type ValidatedClassification,
} from "../core/organizer";
import type { PaperBrief } from "../core/prompt";
import { getPref, setPref } from "../utils/prefs";
import {
  createAbortController,
  type AbortControllerLike,
} from "../utils/runtime";
import {
  addItemToCollection,
  createCollectionByPath,
  listUserCollections,
  removeItemFromCollection,
  resolveCollectionByPath,
} from "../zotero/collections";
import {
  getSelectedItemsSnapshot,
  itemToPaperBrief,
  lookupByItemID,
} from "../zotero/items";
import { loadProviderConfig } from "../zotero/providerConfig";
import {
  addManualTagsToItem,
  listExistingLibraryTags,
  removeManualTagsFromItem,
} from "../zotero/tags";

export interface OrganizeQueueItem {
  id: string;
  itemKey: string;
  itemID: number;
  hasPdf: boolean;
  paper: PaperBrief;
  result: ValidatedClassification | null;
  selectedPath: string;
  status: "pending" | "classifying" | "ready" | "error" | "applying" | "applied";
  error?: string;
}

export interface UndoRecord {
  id: string;
  itemKey: string;
  title: string;
  collectionKey: string | null;
  collectionPath: string | null;
  addedTags: string[];
  autoApplied: boolean;
  createdAt: number;
  undone: boolean;
}

export interface OrganizerState {
  mode: OrganizerMode;
  busy: boolean;
  progress: string | null;
  status: string | null;
  error: string | null;
  collections: CollectionNode[];
  queue: OrganizeQueueItem[];
  history: UndoRecord[];
}

const MAX_SCAN_ITEMS = 15;
const MAX_HISTORY = 25;

function readConfig(): OrganizerConfig {
  const modePref = String(getPref("organizeMode") || "suggest");
  const rawThreshold = Number(getPref("organizeThreshold") || 80);
  const rawMaxTags = Number(getPref("organizeMaxTags") || 3);
  return {
    mode: modePref === "auto" ? "auto" : "suggest",
    confidenceThreshold: Math.max(
      0.5,
      Math.min(0.99, (Number.isFinite(rawThreshold) ? rawThreshold : 80) / 100),
    ),
    minMargin: DEFAULT_ORGANIZER_CONFIG.minMargin,
    maxTags: Math.max(1, Math.min(6, Math.round(Number.isFinite(rawMaxTags) ? rawMaxTags : 3))),
  };
}

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

async function itemHasPdfAttachment(item: any): Promise<boolean> {
  try {
    const attachmentIDs: number[] = item.getAttachments?.() ?? [];
    for (const id of attachmentIDs) {
      const att = (await Zotero.Items.getAsync(id)) as any;
      if (!att) continue;
      if (att.attachmentContentType === "application/pdf") return true;
      const path = String(att.getField?.("title") ?? "").toLowerCase();
      if (path.endsWith(".pdf")) return true;
    }
  } catch {
    // Best-effort check.
  }
  return false;
}

class OrganizerService {
  private state: OrganizerState = {
    mode: readConfig().mode,
    busy: false,
    progress: null,
    status: null,
    error: null,
    collections: [],
    queue: [],
    history: [],
  };

  private listeners = new Set<() => void>();
  private abortController: AbortControllerLike | null = null;
  private processedKeys = new Set<string>();
  private notifierID: number | string | null = null;

  getSnapshot = (): OrganizerState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(patch: Partial<OrganizerState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        Zotero.debug(`[ZRCopilot] Organizer UI listener failed: ${String(error)}`);
      }
    }
  }

  refreshMode(): void {
    this.set({ mode: readConfig().mode });
  }

  setMode(mode: OrganizerMode): void {
    setPref("organizeMode", mode);
    this.set({
      mode,
      status:
        mode === "auto"
          ? "Auto-file enabled for high-confidence existing collections only. New folders always require approval."
          : "Suggest-only mode: every change waits for your review.",
    });
  }

  async refreshCollections(): Promise<CollectionNode[]> {
    try {
      const collections = await listUserCollections();
      this.set({ collections });
      return collections;
    } catch (error) {
      Zotero.debug(`[ZRCopilot] refreshCollections failed: ${String(error)}`);
      return this.state.collections;
    }
  }

  cancel(): void {
    this.abortController?.abort();
  }

  registerNotifier(): void {
    if (this.notifierID !== null || !Zotero.Notifier?.registerObserver) return;
    try {
      this.notifierID = Zotero.Notifier.registerObserver(
        {
          notify: (event: string, type: string, ids: Array<number | string>) => {
            if (event !== "add" || type !== "item") return;
            // Only observe when there are already items scanned or user opts in.
            // Queueing silently without auto-sending respects privacy & cost.
            void this.markNewItemsNotice(ids);
          },
        } as any,
        ["item"],
        "eira-ai-organizer",
      );
    } catch (error) {
      Zotero.debug(`[ZRCopilot] Could not register organizer notifier: ${String(error)}`);
    }
  }

  unregisterNotifier(): void {
    if (this.notifierID === null) return;
    try {
      Zotero.Notifier.unregisterObserver(this.notifierID as any);
    } catch {
      // Ignore shutdown errors.
    }
    this.notifierID = null;
  }

  private async markNewItemsNotice(ids: Array<number | string>): Promise<void> {
    if (!ids.length || this.state.busy) return;
    try {
      let regularCount = 0;
      for (const rawId of ids.slice(0, 5)) {
        const item = (await Zotero.Items.getAsync(Number(rawId))) as any;
        if (item?.isRegularItem?.()) regularCount++;
      }
      if (regularCount > 0) {
        this.set({
          status: `${regularCount} new item(s) added. Click "Scan unfiled PDFs" to review filing suggestions.`,
        });
      }
    } catch {
      // Non-fatal.
    }
  }

  async organizeSelectedItems(): Promise<void> {
    if (this.state.busy) return;
    const snapshot = await getSelectedItemsSnapshot();
    if (!snapshot.length) {
      this.set({
        error: "Select one or more regular items in your Zotero library first.",
        status: null,
      });
      return;
    }
    const items: OrganizeQueueItem[] = [];
    for (const entry of snapshot.slice(0, MAX_SCAN_ITEMS)) {
      const lookup = await lookupByItemID(entry.itemID);
      if (!lookup) continue;
      const rawItem = (await Zotero.Items.getAsync(entry.itemID)) as any;
      items.push({
        id: uid("org"),
        itemKey: lookup.paper.itemKey,
        itemID: entry.itemID,
        hasPdf: rawItem ? await itemHasPdfAttachment(rawItem) : false,
        paper: lookup.paper,
        result: null,
        selectedPath: "",
        status: "pending",
      });
    }
    if (!items.length) {
      this.set({ error: "No usable regular items were found.", status: null });
      return;
    }
    await this.processItems(items);
  }

  async scanUnfiledPdfs(): Promise<void> {
    if (this.state.busy) return;
    this.set({ busy: true, error: null, status: "Scanning library for unfiled PDFs…", progress: null });
    try {
      const libraryID = Zotero.Libraries.userLibraryID;
      const search = new Zotero.Search({ libraryID }) as any;
      search.addCondition("itemType", "isNot", "attachment");
      search.addCondition("itemType", "isNot", "note");
      search.addCondition("itemType", "isNot", "annotation");
      const ids: number[] = (await search.search()) ?? [];

      const candidates: OrganizeQueueItem[] = [];
      for (const id of ids) {
        if (candidates.length >= MAX_SCAN_ITEMS) break;
        const item = (await Zotero.Items.getAsync(id)) as any;
        if (!item || item.deleted || !item.isRegularItem?.()) continue;
        if (this.processedKeys.has(item.key)) continue;
        if (this.state.queue.some((q) => q.itemKey === item.key && q.status !== "applied")) {
          continue;
        }
        if (typeof item.loadDataType === "function") {
          await item.loadDataType("collections");
        }
        const collections: number[] = item.getCollections?.() ?? [];
        if (collections.length > 0) continue;
        const hasPdf = await itemHasPdfAttachment(item);
        if (!hasPdf) continue;
        if (typeof item.loadDataType === "function") {
          await Promise.all([
            item.loadDataType("itemData"),
            item.loadDataType("creators"),
            item.loadDataType("tags"),
          ]);
        }
        candidates.push({
          id: uid("org"),
          itemKey: String(item.key),
          itemID: Number(item.id),
          hasPdf: true,
          paper: itemToPaperBrief(item),
          result: null,
          selectedPath: "",
          status: "pending",
        });
      }

      if (!candidates.length) {
        this.set({
          busy: false,
          progress: null,
          status: "No new unfiled items with PDFs found. Try selecting items manually and clicking \"Organize selected\".",
        });
        return;
      }

      this.set({ busy: false });
      await this.processItems(candidates);
    } catch (error) {
      this.set({
        busy: false,
        progress: null,
        error: `Scan failed: ${friendlyError(error)}`,
      });
    }
  }

  private async processItems(newItems: OrganizeQueueItem[]): Promise<void> {
    const config = readConfig();
    this.set({
      busy: true,
      error: null,
      status: "Loading provider settings…",
      progress: `0 / ${newItems.length}`,
      queue: [
        ...newItems,
        ...this.state.queue.filter(
          (existing) => !newItems.some((n) => n.itemKey === existing.itemKey),
        ),
      ],
    });

    let provider;
    let apiKey: string;
    try {
      const raw = await loadProviderConfig();
      const validated = validateProviderConfig(raw);
      apiKey = validated.apiKey;
      provider = createProvider(validated);
    } catch (error) {
      this.set({
        busy: false,
        progress: null,
        status: null,
        error: friendlyError(error),
      });
      return;
    }

    const [collections, existingTags] = await Promise.all([
      this.refreshCollections(),
      listExistingLibraryTags(120),
    ]);

    const controller = createAbortController();
    this.abortController = controller;
    let completed = 0;

    try {
      for (const entry of newItems) {
        if (controller.signal.aborted) {
          this.set({ status: "Cancelled." });
          break;
        }
        this.patchItem(entry.id, { status: "classifying", error: undefined });
        this.set({
          progress: `${completed + 1} / ${newItems.length}`,
          status: `Classifying "${entry.paper.title || "Untitled"}"…`,
        });

        try {
          const prompt = buildOrganizerPrompt({
            paper: entry.paper,
            collections,
            candidateTags: existingTags,
            maxTags: config.maxTags,
          });
          const rawOutput = await provider.generateStructured({
            system: prompt.system,
            user: prompt.user,
            schema: ORGANIZER_SCHEMA,
            schemaName: "classify_paper",
            schemaDescription:
              "Assign an existing Zotero collection (or propose one new collection) and reusable tags.",
            signal: controller.signal,
            maxOutputTokens: 512,
          });
          const validated = validateClassification(
            rawOutput,
            collections,
            existingTags,
            entry.paper.tags,
            config,
          );
          const selectedPath = validated.collection?.path ?? "";
          this.patchItem(entry.id, {
            result: validated,
            selectedPath,
            status: "ready",
          });
          this.processedKeys.add(entry.itemKey);

          if (config.mode === "auto" && validated.canAutoApply && selectedPath) {
            await this.applyItem(entry.id, {
              collectionPath: selectedPath,
              createNew: false,
              autoApplied: true,
            });
          }
        } catch (error) {
          if (controller.signal.aborted) break;
          this.patchItem(entry.id, {
            status: "error",
            error: friendlyError(error, apiKey),
          });
        }
        completed++;
      }
      if (!controller.signal.aborted) {
        this.set({ status: `Reviewed ${completed} paper(s).` });
      }
    } finally {
      if (this.abortController === controller) {
        this.abortController = null;
      }
      this.set({ busy: false, progress: null });
    }
  }

  private patchItem(id: string, patch: Partial<OrganizeQueueItem>): void {
    this.set({
      queue: this.state.queue.map((item) =>
        item.id === id ? { ...item, ...patch } : item,
      ),
    });
  }

  setSelectedPath(id: string, path: string): void {
    this.patchItem(id, { selectedPath: path });
  }

  dismissItem(id: string): void {
    this.set({
      queue: this.state.queue.filter((item) => item.id !== id),
    });
  }

  async applyItem(
    id: string,
    options: {
      collectionPath?: string;
      createNew?: boolean;
      autoApplied?: boolean;
    } = {},
  ): Promise<void> {
    const entry = this.state.queue.find((item) => item.id === id);
    if (!entry || !entry.result) return;
    this.patchItem(id, { status: "applying", error: undefined });
    try {
      let collectionKey: string | null = null;
      let collectionPath: string | null = null;

      if (options.createNew && entry.result.suggestedNewCollection) {
        const created = await createCollectionByPath(
          entry.result.suggestedNewCollection.parentPath,
          entry.result.suggestedNewCollection.name,
        );
        collectionKey = created.key;
        collectionPath = created.path;
        await this.refreshCollections();
      } else {
        const wanted = (options.collectionPath ?? entry.selectedPath).trim();
        if (wanted) {
          const target = await resolveCollectionByPath(wanted);
          if (!target) {
            throw new Error(
              `Collection "${wanted}" no longer exists. Refresh and pick another folder.`,
            );
          }
          collectionKey = target.key;
          collectionPath = target.path;
        }
      }

      let addedToCollection = false;
      if (collectionKey) {
        addedToCollection = await addItemToCollection(entry.itemKey, collectionKey);
      }
      const addedTags = await addManualTagsToItem(
        entry.itemKey,
        entry.result.tags,
      );

      const record: UndoRecord = {
        id: uid("undo"),
        itemKey: entry.itemKey,
        title: entry.paper.title || "Untitled",
        collectionKey: addedToCollection ? collectionKey : null,
        collectionPath: addedToCollection ? collectionPath : null,
        addedTags,
        autoApplied: Boolean(options.autoApplied),
        createdAt: Date.now(),
        undone: false,
      };
      this.set({
        queue: this.state.queue.filter((item) => item.id !== id),
        history: [record, ...this.state.history].slice(0, MAX_HISTORY),
        status: collectionPath
          ? `Filed "${record.title}" → ${collectionPath}${addedTags.length ? ` (+${addedTags.length} tag(s))` : ""}.`
          : addedTags.length
            ? `Added ${addedTags.length} tag(s) to "${record.title}".`
            : `No changes needed for "${record.title}".`,
      });
    } catch (error) {
      this.patchItem(id, {
        status: "error",
        error: friendlyError(error),
      });
    }
  }

  async undoAction(undoId: string): Promise<void> {
    const record = this.state.history.find((item) => item.id === undoId);
    if (!record || record.undone) return;
    try {
      if (record.collectionKey) {
        await removeItemFromCollection(record.itemKey, record.collectionKey);
      }
      if (record.addedTags.length) {
        await removeManualTagsFromItem(record.itemKey, record.addedTags);
      }
      this.set({
        history: this.state.history.map((item) =>
          item.id === undoId ? { ...item, undone: true } : item,
        ),
        status: `Undid filing/tagging for "${record.title}".`,
        error: null,
      });
    } catch (error) {
      this.set({ error: `Could not undo: ${friendlyError(error)}` });
    }
  }
}

export const organizerService = new OrganizerService();
