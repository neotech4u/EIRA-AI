import {
  createProvider,
  friendlyError,
  PROVIDER_LABELS,
  validateProviderConfig,
  type ProviderConfig,
} from "../ai";
import {
  deriveConversationTitle,
  makeConversationId,
  trimConversationMessages,
  type ConversationRecord,
  type ConversationSummary,
} from "../core/conversation";
import {
  buildAskMessages,
  makeSelectionChipId,
  type ContextChip,
  type PaperBrief,
} from "../core/prompt";
import { copyTextToClipboard } from "../zotero/clipboard";
import {
  deleteConversation as deleteStoredConversation,
  listConversations,
  loadConversation,
  saveConversation,
} from "../zotero/historyStore";
import {
  getSelectedItemsSnapshot,
  lookupByAttachmentID,
  lookupByItemID,
  lookupByItemKey,
} from "../zotero/items";
import { saveAnswerAsNote } from "../zotero/notes";
import {
  getSelectedProvider,
  loadProviderConfig,
} from "../zotero/providerConfig";
import {
  createAbortController,
  type AbortControllerLike,
} from "../utils/runtime";
import { cancelTimeout, scheduleTimeout } from "../utils/timers";

export type PanelTab = "ask" | "organize" | "discover";

export interface UiMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  error?: boolean;
  stopped?: boolean;
  contextLabels?: string[];
}

export interface PanelState {
  activeTab: PanelTab;
  activeConversationId: string;
  conversations: ConversationSummary[];
  historyOpen: boolean;
  chips: ContextChip[];
  messages: UiMessage[];
  draft: string;
  isStreaming: boolean;
  status: string | null;
  notice: string | null;
  lastSavedNote: string | null;
  providerLabel: string;
  contextPreview: boolean;
  busyAddingContext: boolean;
}

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function emptyPaper(): PaperBrief {
  return {
    itemKey: "",
    title: "",
    creators: [],
    year: "",
    itemType: "",
    abstract: "",
    tags: [],
  };
}

class PanelStore {
  private state: PanelState = {
    activeTab: "ask",
    activeConversationId: makeConversationId(),
    conversations: [],
    historyOpen: false,
    chips: [],
    messages: [],
    draft: "",
    isStreaming: false,
    status: null,
    notice: null,
    lastSavedNote: null,
    providerLabel: "Provider: check Settings",
    contextPreview: false,
    busyAddingContext: false,
  };

  private listeners = new Set<() => void>();
  private abortController: AbortControllerLike | null = null;
  private sendPending = false;
  private activeConversationCreatedAt = Date.now();
  private readonly maxChips = 6;

  getSnapshot = (): PanelState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(patch: Partial<PanelState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        Zotero.debug(`[ZRCopilot] UI listener failed: ${String(error)}`);
      }
    }
  }

  setActiveTab(activeTab: PanelTab): void {
    this.set({ activeTab });
  }

  async refreshProviderLabel(): Promise<void> {
    try {
      const provider = getSelectedProvider();
      this.set({
        providerLabel: `Provider: ${PROVIDER_LABELS[provider] ?? provider}`,
      });
    } catch {
      // Keep the existing label; the next Send reports configuration errors.
    }
  }

  setDraft(draft: string): void {
    this.set({ draft });
  }

  setNotice(notice: string | null): void {
    this.set({ notice });
  }

  setStatus(status: string | null): void {
    this.set({ status });
  }

  toggleContextPreview(): void {
    this.set({ contextPreview: !this.state.contextPreview });
  }

  removeChip(id: string): void {
    this.set({ chips: this.state.chips.filter((chip) => chip.id !== id) });
  }

  clearChips(): void {
    this.set({ chips: [] });
  }

  private addChip(chip: ContextChip): void {
    const chips = this.state.chips.filter((existing) => existing.id !== chip.id);
    if (chips.length >= this.maxChips) {
      this.set({
        status: `You can attach up to ${this.maxChips} context chips. Remove one first.`,
      });
      return;
    }
    this.set({
      chips: [...chips, chip],
      activeTab: "ask",
      contextPreview: false,
      status: null,
    });
  }

  /** Called by the reader "Ask AI" popup after the user clicks it. */
  async addReaderSelection(payload: {
    attachmentID?: number;
    selectedText: string;
    pageLabel: string;
  }): Promise<void> {
    const selectedText = payload.selectedText.trim();
    if (!selectedText) {
      this.set({ status: "No text was selected." });
      return;
    }
    this.set({ busyAddingContext: true });
    try {
      const lookup = await lookupByAttachmentID(payload.attachmentID);
      const paper = lookup?.paper ?? {
        ...emptyPaper(),
        title: "This PDF",
        itemType: "document",
      };
      const id = makeSelectionChipId();
      this.addChip({
        id,
        kind: "selection",
        sourceLabel: `Selected text · ${payload.pageLabel || "PDF"} · ${paper.title || "this PDF"}`,
        selectedText,
        pageLabel: payload.pageLabel || "",
        paper,
      });
      this.set({ notice: null, lastSavedNote: null });
    } finally {
      this.set({ busyAddingContext: false });
    }
  }

  /** Attach the items selected in the active Zotero library view. */
  async addSelectedLibraryItems(): Promise<void> {
    if (this.state.busyAddingContext) return;
    this.set({ busyAddingContext: true, status: null });
    try {
      const snapshot = await getSelectedItemsSnapshot();
      if (!snapshot.length) {
        this.set({
          status: "Select one or more regular items (not just PDF attachments) in the library first.",
        });
        return;
      }
      const existingKeys = new Set(
        this.state.chips
          .filter((chip) => chip.kind === "paper")
          .map((chip) => chip.paper.itemKey),
      );
      let plannedCount = this.state.chips.length;
      let added = 0;
      let skipped = 0;
      let limitHit = false;
      for (const entry of snapshot) {
        if (existingKeys.has(entry.itemKey)) {
          skipped++;
          continue;
        }
        if (plannedCount >= this.maxChips) {
          limitHit = true;
          break;
        }
        const lookup = await lookupByItemID(entry.itemID);
        if (!lookup) {
          skipped++;
          continue;
        }
        existingKeys.add(entry.itemKey);
        this.addChip({
          id: uid("paper"),
          kind: "paper",
          sourceLabel: lookup.paper.title || "Untitled item",
          paper: lookup.paper,
        });
        plannedCount++;
        added++;
      }
      if (added === 0) {
        this.set({
          status: skipped
            ? limitHit
              ? `The context is full (limit ${this.maxChips}). Remove a chip to add more.`
              : "Those items are already attached."
            : "Nothing could be added from the current selection.",
        });
      } else if (limitHit) {
        this.set({ status: `Added ${added}; limit is ${this.maxChips} context chips.` });
      }
    } finally {
      this.set({ busyAddingContext: false });
    }
  }

  /** Attach items supplied by Zotero's library or item-pane context menu. */
  async addItemsToContext(items: any[]): Promise<void> {
    if (this.state.busyAddingContext) return;
    this.set({ busyAddingContext: true, status: null });
    try {
      const existingKeys = new Set(
        this.state.chips
          .filter((chip) => chip.kind === "paper")
          .map((chip) => chip.paper.itemKey),
      );
      let added = 0;
      for (const item of items ?? []) {
        if (!item?.id) continue;
        if (item.isRegularItem?.() && existingKeys.has(item.key)) continue;
        if (this.state.chips.length >= this.maxChips) break;
        const lookup = await lookupByItemID(Number(item.id));
        if (!lookup || existingKeys.has(lookup.paper.itemKey)) continue;
        existingKeys.add(lookup.paper.itemKey);
        this.addChip({
          id: uid("paper"),
          kind: "paper",
          sourceLabel: lookup.paper.title || "Untitled item",
          paper: lookup.paper,
        });
        added++;
      }
      if (!added) {
        this.set({
          status:
            this.state.chips.length >= this.maxChips
              ? `The context is full (limit ${this.maxChips}). Remove a chip to add more.`
              : "No usable library item was found in that selection.",
        });
      }
    } finally {
      this.set({ busyAddingContext: false });
    }
  }

  async send(): Promise<void> {
    if (this.state.isStreaming || this.sendPending) return;
    const question = this.state.draft.trim();
    if (!question) {
      this.set({ status: "Type a question first." });
      return;
    }

    const selectedProvider = getSelectedProvider();
    const selectedLabel = PROVIDER_LABELS[selectedProvider] ?? selectedProvider;
    this.sendPending = true;
    this.set({
      status: `Loading saved ${selectedLabel} settings…`,
      notice: null,
      lastSavedNote: null,
    });
    let config: ProviderConfig;
    let provider;
    let configTimedOut = false;
    let configTimer: ReturnType<typeof scheduleTimeout> = null;
    try {
      configTimer = scheduleTimeout(() => {
        configTimedOut = true;
        this.sendPending = false;
        this.set({
          status:
            "Loading saved provider settings timed out. The model request was not sent.",
          notice: `Restart Zotero and try again. If this continues, the saved ${selectedLabel} key lookup may be stuck.`,
        });
      }, 15000);
      const raw = await loadProviderConfig();
      if (configTimedOut) return;
      config = validateProviderConfig(raw);
      provider = createProvider(config);
    } catch (error) {
      if (configTimedOut) return;
      this.sendPending = false;
      this.set({
        status: friendlyError(error),
        notice:
          "Open Settings to configure a provider, or choose Mock / demo to try the panel.",
      });
      return;
    } finally {
      cancelTimeout(configTimer);
    }

    const userMessage: UiMessage = {
      id: uid("user"),
      role: "user",
      content: question,
      createdAt: Date.now(),
      contextLabels: this.state.chips.map((_, index) => `S${index + 1}`),
    };
    const priorHistory = this.state.messages
      .filter((message) => !message.error && !message.stopped)
      .map((message) => ({ role: message.role, content: message.content }));
    const prompt = buildAskMessages({
      chips: this.state.chips,
      history: priorHistory,
      question,
    });
    const assistantID = uid("assistant");
    const assistantMessage: UiMessage = {
      id: assistantID,
      role: "assistant",
      content: "",
      createdAt: Date.now(),
    };
    let controller: AbortControllerLike;
    try {
      controller = createAbortController();
    } catch (error) {
      this.sendPending = false;
      this.set({ status: friendlyError(error) });
      return;
    }
    this.abortController = controller;
    this.set({
      messages: [...this.state.messages, userMessage, assistantMessage],
      draft: "",
      isStreaming: true,
      providerLabel: `Provider: ${PROVIDER_LABELS[config.provider]}`,
      status: prompt.truncated
        ? "Some context was shortened to fit the prompt budget."
        : `Waiting for ${PROVIDER_LABELS[config.provider]}…`,
    });

    let accumulated = "";
    let requestTimedOut = false;
    let requestTimer: ReturnType<typeof scheduleTimeout> = null;
    try {
      requestTimer = scheduleTimeout(() => {
        requestTimedOut = true;
        controller.abort();
      }, 90000);
      for await (const event of provider.streamChat({
        messages: prompt.messages,
        signal: controller.signal,
      })) {
        if (event.type === "text") {
          accumulated += event.delta;
          this.updateMessage(assistantID, { content: accumulated });
        } else if (event.type === "error") {
          throw new Error(event.message);
        }
      }
      if (!accumulated.trim()) {
        this.updateMessage(assistantID, {
          content:
            "The provider returned an empty response. Check the model and try again.",
          error: true,
        });
      } else {
        this.set({ status: null });
      }
    } catch (error) {
      if (requestTimedOut) {
        const hint =
          config.provider === "gemini"
            ? " Try a faster model (e.g. gemini-2.5-flash), check any VPN/proxy, or raise Maximum output tokens in Settings."
            : " Check the connection, model ID, and try again.";
        this.updateMessage(assistantID, {
          content: accumulated
            ? `${accumulated}\n\n**Error:** The ${PROVIDER_LABELS[config.provider]} request timed out.${hint}`
            : `The ${PROVIDER_LABELS[config.provider]} request timed out.${hint}`,
          error: true,
        });
        this.set({ status: null });
      } else if (controller.signal.aborted) {
        this.updateMessage(assistantID, {
          content: accumulated
            ? `${accumulated}\n\n_Stopped._`
            : "_Stopped before the answer started._",
          stopped: true,
        });
        this.set({ status: null });
      } else {
        const message = friendlyError(error, config.apiKey);
        if (accumulated) {
          this.updateMessage(assistantID, {
            content: `${accumulated}\n\n**Error:** ${message}`,
            error: true,
          });
        } else {
          this.updateMessage(assistantID, { content: message, error: true });
        }
        this.set({ status: null });
      }
    } finally {
      cancelTimeout(requestTimer);
      if (this.abortController === controller) {
        this.abortController = null;
      }
      this.sendPending = false;
      this.set({ isStreaming: false });
      void this.persistCurrentConversation();
    }
  }

  private updateMessage(id: string, patch: Partial<UiMessage>): void {
    this.set({
      messages: this.state.messages.map((message) =>
        message.id === id ? { ...message, ...patch } : message,
      ),
    });
  }

  async initHistory(): Promise<void> {
    const conversations = await listConversations();
    this.set({ conversations });
  }

  toggleHistory(): void {
    const nextOpen = !this.state.historyOpen;
    this.set({ historyOpen: nextOpen });
    if (nextOpen) {
      void this.initHistory();
    }
  }

  closeHistory(): void {
    if (this.state.historyOpen) {
      this.set({ historyOpen: false });
    }
  }

  async persistCurrentConversation(): Promise<void> {
    if (!this.state.messages.length) return;
    const now = Date.now();
    const record: ConversationRecord = {
      version: 1,
      id: this.state.activeConversationId,
      title: deriveConversationTitle(this.state.messages, this.state.chips),
      createdAt: this.activeConversationCreatedAt,
      updatedAt: now,
      messages: trimConversationMessages(this.state.messages),
      chips: this.state.chips,
    };
    const conversations = await saveConversation(record);
    if (conversations.length) {
      this.set({ conversations });
    }
  }

  async openConversation(id: string): Promise<void> {
    if (this.state.isStreaming) {
      this.stop();
    }
    const record = await loadConversation(id);
    if (!record) {
      this.set({ status: "Could not load that saved conversation." });
      return;
    }
    this.activeConversationCreatedAt = record.createdAt;
    this.set({
      activeTab: "ask",
      activeConversationId: record.id,
      messages: record.messages,
      chips: record.chips,
      draft: "",
      status: null,
      notice: null,
      lastSavedNote: null,
      contextPreview: false,
      historyOpen: false,
    });
  }

  async deleteConversation(id: string): Promise<void> {
    const conversations = await deleteStoredConversation(id);
    if (id === this.state.activeConversationId) {
      this.activeConversationCreatedAt = Date.now();
      this.set({
        conversations,
        activeConversationId: makeConversationId(),
        messages: [],
        chips: [],
        draft: "",
        status: null,
        notice: null,
        lastSavedNote: null,
        contextPreview: false,
      });
    } else {
      this.set({ conversations });
    }
  }

  async runQuickAction(prompt: string): Promise<void> {
    if (this.state.isStreaming || this.sendPending) return;
    const trimmed = prompt.trim();
    if (!trimmed) return;
    this.set({ draft: trimmed, historyOpen: false });
    await this.send();
  }

  async copyMessage(messageId: string): Promise<boolean> {
    const message = this.state.messages.find((item) => item.id === messageId);
    if (!message || !message.content.trim()) return false;
    const ok = await copyTextToClipboard(message.content);
    if (!ok) {
      this.set({ status: "Could not copy to clipboard." });
    }
    return ok;
  }

  stop(): void {
    this.abortController?.abort();
  }

  newChat(): void {
    this.abortController?.abort();
    this.activeConversationCreatedAt = Date.now();
    this.set({
      activeConversationId: makeConversationId(),
      messages: [],
      draft: "",
      chips: [],
      status: null,
      notice: null,
      lastSavedNote: null,
      contextPreview: false,
      historyOpen: false,
    });
  }

  async retryLast(): Promise<void> {
    if (this.state.isStreaming) return;
    const messages = [...this.state.messages];
    const last = messages[messages.length - 1];
    if (!last || last.role !== "assistant" || !(last.error || last.stopped)) {
      return;
    }
    const userIndex = messages.length - 2;
    const user = messages[userIndex];
    if (!user || user.role !== "user") return;
    messages.splice(userIndex, 2);
    this.set({ messages, draft: user.content });
    await this.send();
  }

  async saveMessageAsNote(messageId: string): Promise<void> {
    const messages = this.state.messages;
    const assistantIndex = messages.findIndex(
      (message) =>
        message.id === messageId &&
        message.role === "assistant" &&
        !message.error &&
        !message.stopped &&
        message.content.trim().length > 0,
    );
    if (assistantIndex === -1) {
      this.set({ status: "There is no completed answer to save yet." });
      return;
    }
    let userContent = "";
    for (let index = assistantIndex - 1; index >= 0; index--) {
      if (messages[index].role === "user") {
        userContent = messages[index].content;
        break;
      }
    }
    const firstPaperChip = this.state.chips.find((chip) => chip.paper.itemKey);
    try {
      const result = await saveAnswerAsNote({
        question: userContent,
        answer: messages[assistantIndex].content,
        parentItemKey: firstPaperChip?.paper.itemKey,
        providerLabel: this.state.providerLabel.replace(/^Provider:\s*/, ""),
      });
      this.set({
        lastSavedNote: result.childOfTitle
          ? `Saved as a child note of "${result.childOfTitle}".`
          : "Saved as a standalone note in My Library.",
        status: null,
      });
    } catch (error) {
      this.set({ status: `Could not save note: ${friendlyError(error)}` });
    }
  }

  async saveLastAnswer(): Promise<void> {
    const messages = this.state.messages;
    let targetId = "";
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index];
      if (message.role === "assistant") {
        if (!message.error && !message.stopped && message.content.trim()) {
          targetId = message.id;
        }
        break;
      }
    }
    if (!targetId) {
      this.set({ status: "There is no completed answer to save yet." });
      return;
    }
    await this.saveMessageAsNote(targetId);
  }

  /** Used after import of a paper from Discover or any future organizer flow. */
  async addPaperByKey(itemKey: string): Promise<void> {
    const lookup = await lookupByItemKey(itemKey);
    if (!lookup) {
      this.set({ status: "That item is no longer in the library." });
      return;
    }
    this.addChip({
      id: uid("paper"),
      kind: "paper",
      sourceLabel: lookup.paper.title || "Untitled item",
      paper: lookup.paper,
    });
  }
}

export const panelStore = new PanelStore();
