import { config } from "../../package.json";
import { PREF_PANE_ID } from "../constants";
import { QUICK_ACTIONS } from "../core/conversation";
import {
  BREAK_MAX_MINUTES,
  BREAK_MIN_MINUTES,
  FOCUS_MAX_MINUTES,
  FOCUS_MIN_MINUTES,
  FOCUS_PRESETS_MIN,
  TIMER_PHASE_LABELS,
  type TimerPhase,
} from "../core/focusTimer";
import { renderMarkdown } from "../core/markdown";
import { buildAskMessages } from "../core/prompt";
import { companionService } from "../services/companionService";
import { discoveryService } from "../services/discoveryService";
import { focusTimerService } from "../services/focusTimerService";
import { organizerService } from "../services/organizerService";
import { cancelTimeout, scheduleTimeout } from "../utils/timers";
import { panelStore, type PanelState, type PanelTab } from "./store";

interface Mount {
  unsubscribe: () => void;
  dispose: () => void;
}

interface MessageRow {
  row: HTMLElement;
  body: HTMLElement;
  actionsRow?: HTMLElement;
  copyTimer?: ReturnType<typeof scheduleTimeout>;
  renderedKey: string;
}

const mounts = new WeakMap<Element, Mount>();
const XHTML_NS = "http://www.w3.org/1999/xhtml";
const ALLOWED_TAGS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "code",
  "strong",
  "em",
  "br",
  "hr",
  "a",
]);

function makeElement<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = doc.createElementNS(
    XHTML_NS,
    tag,
  ) as HTMLElementTagNameMap[K];
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function makeButton(
  doc: Document,
  text: string,
  className: string,
  action?: () => void,
  title?: string,
): HTMLButtonElement {
  const button = makeElement(doc, "button", className, text);
  button.type = "button";
  if (title) button.title = title;
  if (action) button.addEventListener("click", action);
  return button;
}

function openExternalUrl(url: string): void {
  if (!/^https?:\/\//i.test(url)) return;
  try {
    if (typeof Zotero.launchURL === "function") {
      Zotero.launchURL(url);
      return;
    }
  } catch {
    // Ignore launch failures.
  }
}

function cloneSafeNode(doc: Document, node: Node): Node | null {
  if (node.nodeType === 3 /* Node.TEXT_NODE */) {
    return doc.createTextNode(node.textContent ?? "");
  }
  if (node.nodeType !== 1 /* Node.ELEMENT_NODE */) {
    return null;
  }
  const source = node as Element;
  const tag = source.tagName.toLowerCase();
  if (!ALLOWED_TAGS.has(tag)) {
    const fragment = doc.createDocumentFragment();
    for (const child of Array.from(source.childNodes)) {
      const cloned = cloneSafeNode(doc, child);
      if (cloned) fragment.append(cloned);
    }
    return fragment;
  }
  const target = doc.createElementNS(XHTML_NS, tag) as HTMLElement;
  if (tag === "a") {
    const href = source.getAttribute("href") ?? "";
    if (/^https?:\/\//i.test(href)) {
      target.setAttribute("href", href);
      target.setAttribute("target", "_blank");
      target.setAttribute("rel", "noopener noreferrer");
      target.addEventListener("click", (event) => {
        event.preventDefault();
        openExternalUrl(href);
      });
    }
  }
  for (const child of Array.from(source.childNodes)) {
    const cloned = cloneSafeNode(doc, child);
    if (cloned) target.append(cloned);
  }
  return target;
}

function renderMarkdownInto(
  doc: Document,
  target: HTMLElement,
  markdown: string,
): void {
  const html = renderMarkdown(markdown);
  const Parser =
    (doc.defaultView as any)?.DOMParser ??
    (typeof DOMParser === "function" ? DOMParser : undefined);
  if (typeof Parser === "function") {
    const parsed = new Parser().parseFromString(html, "text/html") as Document;
    const fragment = doc.createDocumentFragment();
    for (const child of Array.from(parsed.body?.childNodes ?? [])) {
      const cloned = cloneSafeNode(doc, child);
      if (cloned) fragment.append(cloned);
    }
    target.replaceChildren(fragment);
    return;
  }
  target.textContent = markdown;
}

function formatRelativeTime(timestamp: number): string {
  const diffMs = Math.max(0, Date.now() - timestamp);
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  return new Date(timestamp).toLocaleDateString();
}

function createMessageRow(
  doc: Document,
  message: PanelState["messages"][number],
): MessageRow {
  const row = makeElement(doc, "div");
  let body: HTMLElement;
  if (message.role === "user") {
    if (message.contextLabels?.length) {
      row.append(
        makeElement(
          doc,
          "div",
          "zrcopilot-message-context",
          `Context: ${message.contextLabels.join(", ")}`,
        ),
      );
    }
    body = makeElement(doc, "div", "zrcopilot-user-bubble");
    row.append(body);
    return { row, body, renderedKey: "" };
  }

  const assistant = makeElement(doc, "div", "zrcopilot-assistant");
  assistant.append(
    makeElement(doc, "div", "zrcopilot-assistant-avatar", "✦"),
  );
  const contentCol = makeElement(doc, "div", "zrcopilot-assistant-col");
  body = makeElement(doc, "div", "zrcopilot-assistant-body");

  const actionsRow = makeElement(doc, "div", "zrcopilot-message-actions");
  actionsRow.hidden = true;
  const entry: MessageRow = { row, body, actionsRow, renderedKey: "" };

  const copyBtn = makeButton(
    doc,
    "Copy",
    "zrcopilot-msg-action",
    () => {
      void panelStore.copyMessage(message.id).then((ok) => {
        if (!ok) return;
        copyBtn.textContent = "Copied ✓";
        cancelTimeout(entry.copyTimer ?? null);
        entry.copyTimer = scheduleTimeout(() => {
          copyBtn.textContent = "Copy";
          entry.copyTimer = null;
        }, 1500);
      });
    },
    "Copy response to clipboard",
  );
  const saveBtn = makeButton(
    doc,
    "Save as note",
    "zrcopilot-msg-action",
    () => void panelStore.saveMessageAsNote(message.id),
    "Save this response as a Zotero note",
  );
  actionsRow.append(copyBtn, saveBtn);
  contentCol.append(body, actionsRow);
  assistant.append(contentCol);
  row.append(assistant);
  return entry;
}

function updateMessageRow(
  doc: Document,
  entry: MessageRow,
  message: PanelState["messages"][number],
  isStreamingThisMessage: boolean,
): void {
  const className = `zrcopilot-message zrcopilot-message-${message.role}${
    message.error ? " zrcopilot-message-error" : ""
  }`;
  if (entry.row.className !== className) {
    entry.row.className = className;
  }
  if (entry.actionsRow) {
    const canAct =
      message.role === "assistant" &&
      !isStreamingThisMessage &&
      !message.error &&
      !message.stopped &&
      message.content.trim().length > 0;
    entry.actionsRow.hidden = !canAct;
  }
  const key = `${message.role}:${message.error ? 1 : 0}:${message.stopped ? 1 : 0}:${message.content}`;
  if (entry.renderedKey === key) return;
  entry.renderedKey = key;

  if (message.role === "user") {
    entry.body.textContent = message.content;
    return;
  }

  if (!message.content) {
    const thinking = makeElement(doc, "div", "zrcopilot-thinking");
    thinking.append(
      makeElement(doc, "span"),
      makeElement(doc, "span"),
      makeElement(doc, "span"),
      doc.createTextNode("Thinking…"),
    );
    entry.body.replaceChildren(thinking);
    return;
  }

  const markdownBox = makeElement(doc, "div", "zrcopilot-markdown");
  renderMarkdownInto(doc, markdownBox, message.content);
  entry.body.replaceChildren(markdownBox);
}

/**
 * Mount a native XHTML UI into Zotero's XUL window with all three workspaces:
 * Ask, Organize, and Discover.
 */
export function mountSidePanel(
  container: Element,
  options: { onClose: () => void },
): void {
  const doc = container.ownerDocument;
  const panel = makeElement(doc, "div", "zrcopilot-panel");
  panel.setAttribute("data-testid", "zrcopilot-panel");

  // ── Header ───────────────────────────────────────────────────────────────
  const header = makeElement(doc, "div", "zrcopilot-header");
  const brand = makeElement(doc, "div", "zrcopilot-brand");

  const brandText = makeElement(doc, "div", "zrcopilot-brand-text");
  brandText.append(
    makeElement(doc, "span", "zrcopilot-brand-name", "EIRA AI"),
  );
  brand.append(brandText);

  const actions = makeElement(doc, "div", "zrcopilot-header-actions");
  const historyButton = makeButton(
    doc,
    "◷",
    "zrcopilot-icon-button",
    () => {
      if (!panelStore.getSnapshot().historyOpen) {
        panelStore.setActiveTab("ask");
      }
      panelStore.toggleHistory();
    },
    "Chat history",
  );
  historyButton.setAttribute("aria-label", "Chat history");
  historyButton.setAttribute("aria-expanded", "false");
  actions.append(
    historyButton,
    makeButton(
      doc,
      "⚙",
      "zrcopilot-icon-button",
      () => {
        Zotero.Utilities.Internal.openPreferences(PREF_PANE_ID);
      },
      "Settings",
    ),
    makeButton(
      doc,
      "✕",
      "zrcopilot-icon-button",
      options.onClose,
      "Close side panel",
    ),
  );
  header.append(brand, actions);

  // ── Tabs ─────────────────────────────────────────────────────────────────
  const tabs = makeElement(doc, "div", "zrcopilot-tabs");
  const tabButtons = new Map<PanelTab, HTMLButtonElement>();
  const body = makeElement(doc, "div", "zrcopilot-panel-body");

  (["ask", "organize", "discover"] as PanelTab[]).forEach((tab) => {
    const label = tab[0].toUpperCase() + tab.slice(1);
    const button = makeButton(doc, label, "zrcopilot-tab", () => {
      panelStore.setActiveTab(tab);
      if (tab === "organize") {
        void organizerService.refreshCollections();
      }
    });
    button.setAttribute("role", "tab");
    tabButtons.set(tab, button);
    tabs.append(button);
  });

  // ── ASK VIEW ─────────────────────────────────────────────────────────────
  const askView = makeElement(doc, "div", "zrcopilot-ask");
  const historyDrawer = makeElement(doc, "div", "zrcopilot-history-drawer");
  historyDrawer.hidden = true;
  const historyHeader = makeElement(doc, "div", "zrcopilot-history-header");
  historyHeader.append(
    makeElement(doc, "span", "zrcopilot-section-title", "Saved chats"),
    makeButton(
      doc,
      "＋ New",
      "zrcopilot-link-button",
      () => panelStore.newChat(),
      "Start a new chat",
    ),
  );
  const historyList = makeElement(doc, "div", "zrcopilot-history-list");
  historyDrawer.append(historyHeader, historyList);
  const messages = makeElement(doc, "div", "zrcopilot-messages");
  const empty = makeElement(doc, "div", "zrcopilot-empty");
  empty.append(
    makeElement(doc, "div", "zrcopilot-empty-mark", "✦"),
    makeElement(doc, "h2", "", "Ask while you read"),
    makeElement(
      doc,
      "p",
      "",
      "Select text in a PDF and choose Ask EIRA AI, or attach papers from your library. Nothing is sent until you press Send.",
    ),
    makeButton(
      doc,
      "＋ Add selected library items",
      "zrcopilot-button zrcopilot-button-primary",
      () => void panelStore.addSelectedLibraryItems(),
    ),
  );
  const status = makeElement(doc, "div", "zrcopilot-status-area");
  const chips = makeElement(doc, "div", "zrcopilot-chips");
  const preview = makeElement(doc, "div", "zrcopilot-preview");
  preview.append(
    makeElement(doc, "div", "zrcopilot-preview-title", "What will be sent"),
  );
  const previewPre = makeElement(doc, "pre");
  preview.append(previewPre);

  const composer = makeElement(doc, "div", "zrcopilot-composer");
  const quickActionsRow = makeElement(doc, "div", "zrcopilot-quick-actions");
  quickActionsRow.hidden = true;
  const quickActionButtons: HTMLButtonElement[] = QUICK_ACTIONS.map(
    (action) => {
      const btn = makeButton(
        doc,
        action.label,
        "zrcopilot-quick-chip",
        () => void panelStore.runQuickAction(action.prompt),
        action.prompt,
      );
      quickActionsRow.append(btn);
      return btn;
    },
  );
  const toolRow = makeElement(doc, "div", "zrcopilot-composer-tools");
  const addItemsButton = makeButton(
    doc,
    "＋ Add selected items",
    "zrcopilot-link-button",
    () => void panelStore.addSelectedLibraryItems(),
    "Attach the items currently selected in the Zotero library",
  );
  const previewToggle = makeButton(
    doc,
    "What will be sent?",
    "zrcopilot-link-button",
    () => panelStore.toggleContextPreview(),
  );
  toolRow.append(addItemsButton, previewToggle);

  const inputRow = makeElement(doc, "form", "zrcopilot-input-row");
  let lastSendActivation = 0;
  const activateSend = () => {
    const now = Date.now();
    if (now - lastSendActivation < 350) return;
    lastSendActivation = now;
    if (panelStore.getSnapshot().isStreaming) {
      panelStore.stop();
    } else {
      void panelStore.send();
    }
  };
  inputRow.addEventListener("submit", (event) => {
    event.preventDefault();
    activateSend();
  });
  const textarea = makeElement(doc, "textarea", "zrcopilot-textarea");
  textarea.rows = 3;
  textarea.setAttribute("aria-label", "Question");
  textarea.placeholder = "Ask a question, or attach a passage / paper first…";
  textarea.addEventListener("input", () => panelStore.setDraft(textarea.value));
  textarea.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !(event as any).isComposing) {
      event.preventDefault();
      if (!panelStore.getSnapshot().isStreaming) {
        activateSend();
      }
    }
  });
  const sendButton = makeButton(
    doc,
    "Send",
    "zrcopilot-button zrcopilot-button-primary zrcopilot-send",
  );
  sendButton.type = "submit";
  sendButton.addEventListener("mousedown", (event) => {
    if (event.button === 0 && !sendButton.disabled) {
      event.preventDefault();
      activateSend();
    }
  });
  sendButton.addEventListener("click", (event) => {
    event.preventDefault();
    if (!sendButton.disabled) {
      activateSend();
    }
  });
  inputRow.append(textarea, sendButton);

  const footer = makeElement(doc, "div", "zrcopilot-composer-footer");
  footer.append(
    makeElement(
      doc,
      "span",
      "zrcopilot-kbd-hint",
      "Enter to send · Shift+Enter for a new line",
    ),
  );
  const footerActions = makeElement(doc, "div", "zrcopilot-footer-actions");
  const retryButton = makeButton(
    doc,
    "↻ Retry",
    "zrcopilot-link-button",
    () => void panelStore.retryLast(),
  );
  const newChatButton = makeButton(
    doc,
    "New chat",
    "zrcopilot-link-button",
    () => panelStore.newChat(),
  );
  footerActions.append(retryButton, newChatButton);
  footer.append(footerActions);

  const composerAssist = makeElement(doc, "div", "zrcopilot-composer-assist");
  const composerAssistLeft = makeElement(
    doc,
    "div",
    "zrcopilot-composer-assist-left",
  );
  composerAssistLeft.append(quickActionsRow, toolRow);
  const companionSlotAsk = makeElement(doc, "div", "zrcopilot-companion-slot-ask");
  composerAssist.append(composerAssistLeft, companionSlotAsk);

  composer.append(chips, preview, composerAssist, inputRow, footer);
  askView.append(historyDrawer, messages, empty, status, composer);

  // ── ORGANIZE VIEW ────────────────────────────────────────────────────────
  const organizeView = makeElement(doc, "div", "zrcopilot-feature-view");
  const orgControls = makeElement(doc, "div", "zrcopilot-feature-controls");
  const orgBtnRow = makeElement(doc, "div", "zrcopilot-action-row");
  const orgScanBtn = makeButton(
    doc,
    "Scan unfiled PDFs",
    "zrcopilot-button zrcopilot-button-primary",
    () => void organizerService.scanUnfiledPdfs(),
    "Find unfiled regular items with PDF attachments and propose folders + tags",
  );
  const orgSelectedBtn = makeButton(
    doc,
    "Organize selected",
    "zrcopilot-button",
    () => void organizerService.organizeSelectedItems(),
    "Classify the items currently selected in your library",
  );
  const orgCancelBtn = makeButton(
    doc,
    "Stop",
    "zrcopilot-button zrcopilot-button-danger",
    () => organizerService.cancel(),
  );
  orgBtnRow.append(orgScanBtn, orgSelectedBtn, orgCancelBtn);

  const orgModeRow = makeElement(doc, "div", "zrcopilot-mode-row");
  orgModeRow.append(makeElement(doc, "span", "zrcopilot-muted-label", "Mode:"));
  const orgModeSuggest = makeButton(
    doc,
    "Suggest only",
    "zrcopilot-pill",
    () => organizerService.setMode("suggest"),
  );
  const orgModeAuto = makeButton(
    doc,
    "Auto-file high confidence",
    "zrcopilot-pill",
    () => organizerService.setMode("auto"),
  );
  orgModeRow.append(orgModeSuggest, orgModeAuto);
  orgControls.append(orgBtnRow, orgModeRow);

  const orgBanners = makeElement(doc, "div", "zrcopilot-status-area");
  const orgScroll = makeElement(doc, "div", "zrcopilot-feature-scroll");
  const orgQueueEl = makeElement(doc, "div", "zrcopilot-card-list");
  const orgHistoryEl = makeElement(doc, "div", "zrcopilot-history-section");
  orgScroll.append(orgQueueEl, orgHistoryEl);
  organizeView.append(orgControls, orgBanners, orgScroll);

  // ── DISCOVER VIEW ────────────────────────────────────────────────────────
  const discoverView = makeElement(doc, "div", "zrcopilot-feature-view");
  const discControls = makeElement(doc, "div", "zrcopilot-feature-controls");
  const discForm = makeElement(doc, "form", "zrcopilot-search-row");
  const discInput = makeElement(doc, "input", "zrcopilot-search-input");
  discInput.type = "search";
  discInput.placeholder = "Search topic, keywords, or research question…";
  discInput.setAttribute("aria-label", "Literature search query");
  discInput.addEventListener("input", () =>
    discoveryService.setQuery(discInput.value),
  );
  const discSearchBtn = makeButton(
    doc,
    "Search",
    "zrcopilot-button zrcopilot-button-primary",
  );
  discSearchBtn.type = "submit";
  discForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (discoveryService.getSnapshot().busy) {
      discoveryService.cancel();
    } else {
      void discoveryService.search();
    }
  });
  discSearchBtn.addEventListener("click", (event) => {
    event.preventDefault();
    if (discoveryService.getSnapshot().busy) {
      discoveryService.cancel();
    } else {
      void discoveryService.search();
    }
  });
  discForm.append(discInput, discSearchBtn);

  const discOptionsRow = makeElement(doc, "label", "zrcopilot-checkbox-row");
  const discAiToggle = makeElement(doc, "input");
  discAiToggle.type = "checkbox";
  discAiToggle.checked = discoveryService.getSnapshot().useAiAssist;
  discAiToggle.addEventListener("change", () =>
    discoveryService.setUseAiAssist(discAiToggle.checked),
  );
  discOptionsRow.append(
    discAiToggle,
    doc.createTextNode("Use AI to expand queries & explain relevance"),
  );
  discControls.append(discForm, discOptionsRow);

  const discBanners = makeElement(doc, "div", "zrcopilot-status-area");
  const discScroll = makeElement(doc, "div", "zrcopilot-feature-scroll");
  const discResultsEl = makeElement(doc, "div", "zrcopilot-card-list");
  discScroll.append(discResultsEl);
  discoverView.append(discControls, discBanners, discScroll);

  // ── Transparent EIRA companion (beside quick actions on Ask; corner on Organize/Discover) ──
  let companionMinimized = false;
  const companionDock = makeElement(doc, "div", "zrcopilot-companion-dock");
  companionDock.setAttribute("data-testid", "zrcopilot-companion-dock");

  const companion = makeElement(
    doc,
    "div",
    "zrcopilot-companion zrcopilot-companion-idle",
  );
  companion.setAttribute("role", "button");
  companion.tabIndex = 0;
  companion.setAttribute("aria-label", "EIRA AI companion");
  companion.addEventListener("click", (event) => {
    event.stopPropagation();
    companionService.handleClick();
  });
  companion.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      companionService.handleClick();
    }
  });

  const companionBubble = makeElement(doc, "div", "zrcopilot-companion-bubble");
  companionBubble.setAttribute("role", "status");
  companionBubble.setAttribute("aria-live", "polite");
  companionBubble.title = "Click to dismiss";
  companionBubble.hidden = true;
  companionBubble.addEventListener("click", (event) => {
    event.stopPropagation();
    companionService.dismissMessage();
  });

  const companionGlow = makeElement(doc, "span", "zrcopilot-companion-glow");
  const companionBot = makeElement(doc, "span", "zrcopilot-companion-bot");
  const companionImg = makeElement(doc, "img", "zrcopilot-companion-image");
  companionImg.src = `chrome://${config.addonRef}/content/icons/companion.png`;
  companionImg.alt = "";
  companionImg.width = 56;
  companionImg.height = 62;
  const eyeLeft = makeElement(
    doc,
    "span",
    "zrcopilot-companion-eye zrcopilot-companion-eye-left",
  );
  const eyeRight = makeElement(
    doc,
    "span",
    "zrcopilot-companion-eye zrcopilot-companion-eye-right",
  );
  companionBot.append(companionImg, eyeLeft, eyeRight);
  const companionBadge = makeElement(doc, "span", "zrcopilot-companion-badge");
  companionBadge.setAttribute("aria-hidden", "true");
  companionBadge.hidden = true;
  const companionOrbit = makeElement(doc, "span", "zrcopilot-companion-orbit");
  companion.append(companionGlow, companionBot, companionBadge, companionOrbit);

  const companionStatus = makeElement(
    doc,
    "span",
    "zrcopilot-companion-status",
    "Ready",
  );

  const companionToggle = makeButton(
    doc,
    "▾",
    "zrcopilot-icon-button zrcopilot-companion-toggle",
    () => {
      companionService.notifyActivity();
      companionMinimized = !companionMinimized;
      companionDock.classList.toggle(
        "zrcopilot-companion-dock-minimized",
        companionMinimized,
      );
      companionToggle.textContent = companionMinimized ? "▴" : "▾";
      companionToggle.title = companionMinimized
        ? "Expand companion"
        : "Minimize companion";
      companionToggle.setAttribute("aria-label", companionToggle.title);
      companionToggle.setAttribute(
        "aria-expanded",
        String(!companionMinimized),
      );
    },
    "Minimize companion",
  );
  companionToggle.setAttribute("aria-label", "Minimize companion");
  companionToggle.setAttribute("aria-expanded", "true");

  companionDock.append(companion, companionStatus, companionToggle);
  composer.append(companionBubble);
  companionSlotAsk.append(companionDock);

  // ── Focus & Break Timer (compact bottom strip, shared across all tabs) ──
  const SVG_NS = "http://www.w3.org/2000/svg";
  const FOCUS_RING_RADIUS = 9;
  const FOCUS_RING_CIRCUMFERENCE = 2 * Math.PI * FOCUS_RING_RADIUS;
  let focusPopoverOpen = false;

  const focusWrap = makeElement(doc, "div", "zrcopilot-focus-wrap");
  focusWrap.setAttribute("data-phase", "focus");
  focusWrap.setAttribute("data-status", "ready");
  focusWrap.setAttribute("role", "region");
  focusWrap.setAttribute("aria-label", "Focus and break timer");

  // Shown only right after a focus or break phase finishes.
  const focusOffer = makeElement(doc, "div", "zrcopilot-focus-offer");
  focusOffer.hidden = true;
  const focusOfferText = makeElement(doc, "span", "zrcopilot-focus-offer-text");
  const focusOfferActions = makeElement(
    doc,
    "div",
    "zrcopilot-focus-offer-actions",
  );
  const focusOfferShortBtn = makeButton(
    doc,
    "Short",
    "zrcopilot-focus-btn zrcopilot-focus-btn-primary",
    () => {
      focusPopoverOpen = false;
      focusTimerService.startBreak("shortBreak");
    },
    "Start a short break",
  );
  const focusOfferLongBtn = makeButton(
    doc,
    "Long",
    "zrcopilot-focus-btn",
    () => {
      focusPopoverOpen = false;
      focusTimerService.startBreak("longBreak");
    },
    "Start a long break",
  );
  const focusOfferNextFocusBtn = makeButton(
    doc,
    "Focus",
    "zrcopilot-focus-btn zrcopilot-focus-btn-primary",
    () => {
      focusPopoverOpen = false;
      focusTimerService.startNextFocus();
    },
    "Start another focus session",
  );
  const focusOfferSkipBtn = makeButton(
    doc,
    "Skip",
    "zrcopilot-focus-btn",
    () => {
      focusPopoverOpen = false;
      focusTimerService.skipBreak();
    },
    "Skip and return to Focus",
  );
  focusOfferActions.append(
    focusOfferShortBtn,
    focusOfferLongBtn,
    focusOfferNextFocusBtn,
    focusOfferSkipBtn,
  );
  focusOffer.append(focusOfferText, focusOfferActions);

  const focusBar = makeElement(doc, "div", "zrcopilot-focus-bar");
  focusBar.setAttribute("data-phase", "focus");
  focusBar.setAttribute("data-status", "ready");

  const focusLeft = makeElement(doc, "div", "zrcopilot-focus-left");
  const focusRing = doc.createElementNS(SVG_NS, "svg");
  focusRing.setAttribute("class", "zrcopilot-focus-ring");
  focusRing.setAttribute("viewBox", "0 0 24 24");
  focusRing.setAttribute("aria-hidden", "true");
  const ringTrack = doc.createElementNS(SVG_NS, "circle");
  ringTrack.setAttribute("class", "zrcopilot-focus-ring-track");
  ringTrack.setAttribute("cx", "12");
  ringTrack.setAttribute("cy", "12");
  ringTrack.setAttribute("r", String(FOCUS_RING_RADIUS));
  const ringProgress = doc.createElementNS(SVG_NS, "circle");
  ringProgress.setAttribute("class", "zrcopilot-focus-ring-progress");
  ringProgress.setAttribute("cx", "12");
  ringProgress.setAttribute("cy", "12");
  ringProgress.setAttribute("r", String(FOCUS_RING_RADIUS));
  ringProgress.setAttribute(
    "stroke-dasharray",
    String(FOCUS_RING_CIRCUMFERENCE),
  );
  ringProgress.setAttribute(
    "stroke-dashoffset",
    String(FOCUS_RING_CIRCUMFERENCE),
  );
  focusRing.append(ringTrack, ringProgress);

  const focusTimeEl = makeElement(doc, "span", "zrcopilot-focus-time", "25:00");
  focusTimeEl.setAttribute("aria-live", "off");
  const focusMetaEl = makeElement(
    doc,
    "span",
    "zrcopilot-focus-status",
    "Focus · Ready",
  );
  focusMetaEl.setAttribute("role", "status");
  focusMetaEl.setAttribute("aria-live", "polite");
  focusLeft.append(focusRing, focusTimeEl, focusMetaEl);

  const focusControls = makeElement(doc, "div", "zrcopilot-focus-controls");
  const focusDurationBtn = makeButton(
    doc,
    "25m ▾",
    "zrcopilot-focus-btn zrcopilot-focus-btn-duration",
    () => {
      focusPopoverOpen = !focusPopoverOpen;
      if (focusPopoverOpen) {
        const snap = focusTimerService.getSnapshot();
        focusCustomInput.value = String(snap.selectedMinutes);
        shortBreakInput.value = String(snap.shortBreakMinutes);
        longBreakInput.value = String(snap.longBreakMinutes);
        focusTimerService.clearValidationError();
      }
      renderFocusTimer();
      if (focusPopoverOpen) {
        focusCustomInput.focus?.();
      }
    },
    "Configure focus and break durations",
  );
  focusDurationBtn.setAttribute("aria-expanded", "false");

  const focusPrimaryBtn = makeButton(
    doc,
    "Start",
    "zrcopilot-focus-btn zrcopilot-focus-btn-primary",
    () => {
      const snap = focusTimerService.getSnapshot();
      if (snap.status === "focusing") {
        focusTimerService.pause();
      } else if (snap.status === "paused") {
        focusTimerService.resume();
      } else {
        focusPopoverOpen = false;
        focusTimerService.start();
      }
    },
    "Start timer",
  );

  const focusResetBtn = makeButton(
    doc,
    "↺",
    "zrcopilot-focus-btn zrcopilot-focus-btn-reset",
    () => {
      focusTimerService.reset();
    },
    "Reset current phase",
  );
  focusResetBtn.setAttribute("aria-label", "Reset current phase");
  focusControls.append(focusDurationBtn, focusPrimaryBtn, focusResetBtn);

  const focusPopover = makeElement(doc, "div", "zrcopilot-focus-popover");
  focusPopover.hidden = true;

  // Phase selector (user always keeps full control over transitions).
  focusPopover.append(
    makeElement(doc, "div", "zrcopilot-focus-popover-title", "Mode"),
  );
  const focusPhaseRow = makeElement(doc, "div", "zrcopilot-focus-presets");
  const PHASE_SHORT_LABELS: Record<TimerPhase, string> = {
    focus: "Focus",
    shortBreak: "Short",
    longBreak: "Long",
  };
  const focusPhaseButtons = (
    ["focus", "shortBreak", "longBreak"] as TimerPhase[]
  ).map((phase) => {
    const btn = makeButton(
      doc,
      PHASE_SHORT_LABELS[phase],
      "zrcopilot-focus-btn zrcopilot-focus-preset",
      () => {
        focusTimerService.selectPhase(phase);
        renderFocusTimer();
      },
      `Switch to ${TIMER_PHASE_LABELS[phase]}`,
    );
    focusPhaseRow.append(btn);
    return { phase, btn };
  });

  focusPopover.append(
    focusPhaseRow,
    makeElement(doc, "div", "zrcopilot-focus-popover-title", "Focus length"),
  );
  const focusPresetsRow = makeElement(doc, "div", "zrcopilot-focus-presets");
  const focusPresetButtons = FOCUS_PRESETS_MIN.map((minutes) => {
    const btn = makeButton(
      doc,
      `${minutes}m`,
      "zrcopilot-focus-btn zrcopilot-focus-preset",
      () => {
        if (focusTimerService.selectPreset(minutes)) {
          focusCustomInput.value = String(minutes);
          renderFocusTimer();
        }
      },
      `Set focus duration to ${minutes} minutes`,
    );
    focusPresetsRow.append(btn);
    return { minutes, btn };
  });

  const focusCustomForm = makeElement(doc, "form", "zrcopilot-focus-custom");
  const focusCustomInput = makeElement(
    doc,
    "input",
    "zrcopilot-focus-custom-input",
  );
  focusCustomInput.type = "number";
  focusCustomInput.min = String(FOCUS_MIN_MINUTES);
  focusCustomInput.max = String(FOCUS_MAX_MINUTES);
  focusCustomInput.step = "1";
  focusCustomInput.placeholder = `${FOCUS_MIN_MINUTES}–${FOCUS_MAX_MINUTES} min`;
  focusCustomInput.setAttribute("aria-label", "Custom focus duration in minutes");
  const focusCustomSetBtn = makeButton(
    doc,
    "Set",
    "zrcopilot-focus-btn",
    undefined,
    "Apply custom focus duration",
  );
  focusCustomSetBtn.type = "submit";
  focusCustomForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (focusTimerService.applyCustomMinutes(focusCustomInput.value)) {
      renderFocusTimer();
    }
  });
  focusCustomInput.addEventListener("input", () => {
    focusTimerService.clearValidationError();
  });
  focusCustomForm.append(focusCustomInput, focusCustomSetBtn);

  const focusErrorEl = makeElement(doc, "div", "zrcopilot-focus-error");
  focusErrorEl.hidden = true;

  // Break duration controls
  const breakTitle = makeElement(
    doc,
    "div",
    "zrcopilot-focus-popover-title",
    "Break lengths (min)",
  );
  const breakForm = makeElement(doc, "form", "zrcopilot-focus-breaks");
  const shortBreakLabel = makeElement(doc, "label", "zrcopilot-focus-break-field");
  shortBreakLabel.append(makeElement(doc, "span", "", "Short"));
  const shortBreakInput = makeElement(
    doc,
    "input",
    "zrcopilot-focus-custom-input",
  );
  shortBreakInput.type = "number";
  shortBreakInput.min = String(BREAK_MIN_MINUTES);
  shortBreakInput.max = String(BREAK_MAX_MINUTES);
  shortBreakInput.step = "1";
  shortBreakInput.setAttribute("aria-label", "Short break duration in minutes");
  shortBreakLabel.append(shortBreakInput);

  const longBreakLabel = makeElement(doc, "label", "zrcopilot-focus-break-field");
  longBreakLabel.append(makeElement(doc, "span", "", "Long"));
  const longBreakInput = makeElement(
    doc,
    "input",
    "zrcopilot-focus-custom-input",
  );
  longBreakInput.type = "number";
  longBreakInput.min = String(BREAK_MIN_MINUTES);
  longBreakInput.max = String(BREAK_MAX_MINUTES);
  longBreakInput.step = "1";
  longBreakInput.setAttribute("aria-label", "Long break duration in minutes");
  longBreakLabel.append(longBreakInput);

  const breakSaveBtn = makeButton(
    doc,
    "Set",
    "zrcopilot-focus-btn",
    undefined,
    "Save break durations",
  );
  breakSaveBtn.type = "submit";
  breakForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const okShort = focusTimerService.applyBreakMinutes(
      "shortBreak",
      shortBreakInput.value,
    );
    if (!okShort) return;
    focusTimerService.applyBreakMinutes("longBreak", longBreakInput.value);
  });
  shortBreakInput.addEventListener("input", () => {
    focusTimerService.clearValidationError();
  });
  longBreakInput.addEventListener("input", () => {
    focusTimerService.clearValidationError();
  });
  breakForm.append(shortBreakLabel, longBreakLabel, breakSaveBtn);

  const breakErrorEl = makeElement(doc, "div", "zrcopilot-focus-error");
  breakErrorEl.hidden = true;

  // Cycle summary & safe reset
  const focusCycleRow = makeElement(doc, "div", "zrcopilot-focus-cycle-row");
  const focusCycleCountEl = makeElement(
    doc,
    "span",
    "zrcopilot-focus-cycle-count",
    "Completed: 0",
  );
  const focusNewCycleBtn = makeButton(
    doc,
    "New cycle",
    "zrcopilot-link-button",
    () => {
      focusTimerService.resetCycle();
      focusPopoverOpen = false;
      renderFocusTimer();
    },
    "Reset completed count and return to Focus",
  );
  focusCycleRow.append(focusCycleCountEl, focusNewCycleBtn);

  focusPopover.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      focusPopoverOpen = false;
      focusTimerService.clearValidationError();
      renderFocusTimer();
      focusDurationBtn.focus?.();
    }
  });
  focusPopover.append(
    focusPresetsRow,
    focusCustomForm,
    focusErrorEl,
    breakTitle,
    breakForm,
    breakErrorEl,
    focusCycleRow,
  );

  focusBar.append(focusPopover, focusLeft, focusControls);
  focusWrap.append(focusOffer, focusBar);

  panel.append(header, tabs, body, focusWrap);
  container.replaceChildren(panel);

  const messageRows = new Map<string, MessageRow>();
  let historyRenderKey = "";
  let lastScrollKey = "";

  // ── RENDER HELPERS ───────────────────────────────────────────────────────
  const renderHistory = (askState: PanelState) => {
    historyDrawer.hidden = !askState.historyOpen;
    const key = `${askState.historyOpen}:${askState.activeConversationId}:${askState.conversations
      .map((c) => `${c.id}:${c.updatedAt}:${c.messageCount}:${c.title}`)
      .join("|")}`;
    if (key === historyRenderKey) return;
    historyRenderKey = key;
    if (!askState.historyOpen) return;

    historyList.replaceChildren();
    if (!askState.conversations.length) {
      historyList.append(
        makeElement(doc, "div", "zrcopilot-history-empty", "No saved chats yet."),
      );
      return;
    }

    for (const convo of askState.conversations) {
      const isActive = convo.id === askState.activeConversationId;
      const item = makeElement(
        doc,
        "div",
        `zrcopilot-history-item${isActive ? " zrcopilot-history-item-active" : ""}`,
      );
      const openBtn = makeButton(
        doc,
        "",
        "zrcopilot-history-open",
        () => void panelStore.openConversation(convo.id),
        convo.title,
      );
      openBtn.append(
        makeElement(doc, "span", "zrcopilot-history-item-title", convo.title),
        makeElement(
          doc,
          "span",
          "zrcopilot-history-item-meta",
          `${convo.messageCount} msg · ${formatRelativeTime(convo.updatedAt)}`,
        ),
      );
      const deleteBtn = makeButton(
        doc,
        "×",
        "zrcopilot-history-item-delete",
        () => void panelStore.deleteConversation(convo.id),
        "Delete chat",
      );
      deleteBtn.setAttribute("aria-label", `Delete ${convo.title}`);
      item.append(openBtn, deleteBtn);
      historyList.append(item);
    }
  };
  const BADGE_GLYPHS: Record<string, string> = {
    book: "▤",
    dots: "•••",
    spark: "✦",
    layers: "≡",
    search: "⌕",
    check: "✓",
    alert: "!",
    zzz: "z",
  };

  let renderedBadge = "";
  let renderedAsset = "companion.png";
  const renderCompanion = () => {
    const {
      state: mood,
      meta,
      signals,
      message,
      quietMode,
      isFocusing,
      isOnBreak,
      breakKind,
    } = companionService.getSnapshot();
    const showFocusLabel =
      isFocusing && mood === "working" && !signals.isWorking;
    const showShortBreakLabel =
      isOnBreak && breakKind === "shortBreak" && mood === "idle";
    const showLongBreakLabel =
      isOnBreak && breakKind === "longBreak" && mood === "sleeping";
    const showBreakStyle = showShortBreakLabel || showLongBreakLabel;
    const nextClass = `zrcopilot-companion zrcopilot-companion-${mood}`;
    if (companion.className !== nextClass) {
      companion.className = nextClass;
    }
    if (meta.asset !== renderedAsset) {
      renderedAsset = meta.asset;
      companionImg.src = `chrome://${config.addonRef}/content/icons/${meta.asset}`;
    }
    const statusText = showFocusLabel
      ? "Focusing"
      : showShortBreakLabel
        ? "Short break"
        : showLongBreakLabel
          ? "Long break"
          : meta.statusText;
    if (companionStatus.textContent !== statusText) {
      companionStatus.textContent = statusText;
    }
    companionDock.classList.toggle(
      "zrcopilot-companion-dock-error",
      mood === "error",
    );
    companionDock.classList.toggle(
      "zrcopilot-companion-dock-success",
      mood === "success",
    );
    companionDock.classList.toggle(
      "zrcopilot-companion-dock-quiet",
      quietMode,
    );
    companionDock.classList.toggle(
      "zrcopilot-companion-dock-focusing",
      showFocusLabel,
    );
    companionDock.classList.toggle(
      "zrcopilot-companion-dock-break",
      showBreakStyle,
    );
    companionBubble.classList.toggle(
      "zrcopilot-companion-bubble-error",
      mood === "error",
    );
    companionBubble.classList.toggle(
      "zrcopilot-companion-bubble-success",
      mood === "success",
    );
    if (message) {
      if (companionBubble.textContent !== message) {
        companionBubble.textContent = message;
      }
      companionBubble.hidden = false;
    } else {
      companionBubble.hidden = true;
    }
    if (meta.badge !== renderedBadge) {
      renderedBadge = meta.badge;
      const glyph = BADGE_GLYPHS[meta.badge] ?? "";
      companionBadge.textContent = glyph;
      companionBadge.dataset.badge = meta.badge;
      companionBadge.hidden = !glyph;
    }
    const baseLabel = showFocusLabel
      ? "EIRA AI is focusing with you"
      : showShortBreakLabel
        ? "EIRA AI is relaxing on a short break"
        : showLongBreakLabel
          ? "EIRA AI is resting on a long break"
          : meta.ariaLabel;
    const label = quietMode ? `${baseLabel} (Quiet Mode)` : baseLabel;
    companion.setAttribute("aria-label", label);
    companion.title = label;
  };

  const renderFocusTimer = () => {
    const snap = focusTimerService.getSnapshot();
    focusWrap.setAttribute("data-phase", snap.phase);
    focusWrap.setAttribute("data-status", snap.status);
    focusBar.setAttribute("data-phase", snap.phase);
    focusBar.setAttribute("data-status", snap.status);
    if (focusTimeEl.textContent !== snap.formattedTime) {
      focusTimeEl.textContent = snap.formattedTime;
    }
    const metaText = `${snap.phaseLabel} · ${snap.statusLabel}`;
    if (focusMetaEl.textContent !== metaText) {
      focusMetaEl.textContent = metaText;
    }
    const offset = FOCUS_RING_CIRCUMFERENCE * (1 - snap.progress);
    ringProgress.setAttribute("stroke-dashoffset", offset.toFixed(2));

    const durationLabel = `${snap.phaseMinutes}m ▾`;
    if (focusDurationBtn.textContent !== durationLabel) {
      focusDurationBtn.textContent = durationLabel;
    }
    focusDurationBtn.setAttribute("aria-expanded", String(focusPopoverOpen));

    const primaryLabel =
      snap.status === "focusing"
        ? "Pause"
        : snap.status === "paused"
          ? "Resume"
          : "Start";
    const primaryTitle =
      snap.status === "focusing"
        ? `Pause ${snap.phaseLabel.toLowerCase()}`
        : snap.status === "paused"
          ? `Resume ${snap.phaseLabel.toLowerCase()}`
          : `Start ${snap.phaseLabel.toLowerCase()}`;
    if (focusPrimaryBtn.textContent !== primaryLabel) {
      focusPrimaryBtn.textContent = primaryLabel;
    }
    focusPrimaryBtn.title = primaryTitle;
    focusResetBtn.disabled = snap.status === "ready";

    // Completion transition offer (user stays in control of every transition).
    const showOffer = snap.status === "completed";
    focusOffer.hidden = !showOffer;
    if (showOffer) {
      if (snap.phase === "focus") {
        focusOfferText.textContent = snap.suggestLongBreak
          ? `Focus #${snap.completedFocusCount} done — long break?`
          : `Focus #${snap.completedFocusCount} complete`;
        focusOfferShortBtn.textContent = `Short (${snap.shortBreakMinutes}m)`;
        focusOfferLongBtn.textContent = `Long (${snap.longBreakMinutes}m)`;
        focusOfferShortBtn.classList.toggle(
          "zrcopilot-focus-btn-primary",
          !snap.suggestLongBreak,
        );
        focusOfferLongBtn.classList.toggle(
          "zrcopilot-focus-btn-primary",
          snap.suggestLongBreak,
        );
        focusOfferShortBtn.hidden = false;
        focusOfferLongBtn.hidden = false;
        focusOfferNextFocusBtn.hidden = true;
      } else {
        focusOfferText.textContent = "Break complete";
        focusOfferNextFocusBtn.textContent = `Focus (${snap.selectedMinutes}m)`;
        focusOfferShortBtn.hidden = true;
        focusOfferLongBtn.hidden = true;
        focusOfferNextFocusBtn.hidden = false;
      }
    }

    focusPopover.hidden = !focusPopoverOpen;
    for (const { phase, btn } of focusPhaseButtons) {
      btn.classList.toggle(
        "zrcopilot-focus-preset-active",
        snap.phase === phase,
      );
    }
    for (const { minutes, btn } of focusPresetButtons) {
      btn.classList.toggle(
        "zrcopilot-focus-preset-active",
        snap.selectedMinutes === minutes,
      );
    }
    const countText = `Completed: ${snap.completedFocusCount}`;
    if (focusCycleCountEl.textContent !== countText) {
      focusCycleCountEl.textContent = countText;
    }
    if (snap.validationError) {
      focusErrorEl.textContent = snap.validationError;
      focusErrorEl.hidden = false;
    } else {
      focusErrorEl.textContent = "";
      focusErrorEl.hidden = true;
    }
    if (snap.breakValidationError) {
      breakErrorEl.textContent = snap.breakValidationError;
      breakErrorEl.hidden = false;
    } else {
      breakErrorEl.textContent = "";
      breakErrorEl.hidden = true;
    }
  };

  const renderOrganize = () => {
    const state = organizerService.getSnapshot();
    orgScanBtn.disabled = state.busy;
    orgSelectedBtn.disabled = state.busy;
    orgCancelBtn.hidden = !state.busy;
    orgModeSuggest.classList.toggle(
      "zrcopilot-pill-active",
      state.mode === "suggest",
    );
    orgModeAuto.classList.toggle(
      "zrcopilot-pill-active",
      state.mode === "auto",
    );

    orgBanners.replaceChildren();
    if (state.error) {
      orgBanners.append(
        makeElement(
          doc,
          "div",
          "zrcopilot-banner zrcopilot-banner-warning",
          state.error,
        ),
      );
    }
    if (state.status || state.progress) {
      const text = state.progress
        ? `${state.status ?? "Working…"} (${state.progress})`
        : state.status!;
      orgBanners.append(
        makeElement(doc, "div", "zrcopilot-banner zrcopilot-banner-info", text),
      );
    }

    orgQueueEl.replaceChildren();
    if (!state.queue.length) {
      const emptyCard = makeElement(doc, "div", "zrcopilot-empty-inline");
      emptyCard.append(
        makeElement(doc, "strong", "", "Ready to organize"),
        makeElement(
          doc,
          "p",
          "",
          "Click \"Scan unfiled PDFs\" to find unfiled papers with PDFs, or select items in Zotero and click \"Organize selected\". Nothing changes without your approval in Suggest mode.",
        ),
      );
      orgQueueEl.append(emptyCard);
    } else {
      for (const item of state.queue) {
        const card = makeElement(doc, "div", "zrcopilot-card");
        const titleRow = makeElement(doc, "div", "zrcopilot-card-head");
        titleRow.append(
          makeElement(
            doc,
            "div",
            "zrcopilot-card-title",
            item.paper.title || "Untitled item",
          ),
        );
        if (item.hasPdf) {
          titleRow.append(
            makeElement(doc, "span", "zrcopilot-badge zrcopilot-badge-accent", "PDF"),
          );
        }
        card.append(titleRow);

        const metaParts = [
          item.paper.creators.slice(0, 2).join(", "),
          item.paper.year,
        ].filter(Boolean);
        if (metaParts.length) {
          card.append(
            makeElement(doc, "div", "zrcopilot-card-meta", metaParts.join(" · ")),
          );
        }

        if (item.status === "classifying" || item.status === "pending") {
          card.append(
            makeElement(
              doc,
              "div",
              "zrcopilot-card-note",
              item.status === "classifying" ? "Analyzing paper…" : "Queued…",
            ),
          );
        } else if (item.status === "error") {
          card.append(
            makeElement(
              doc,
              "div",
              "zrcopilot-banner zrcopilot-banner-warning zrcopilot-inline-banner",
              item.error || "Classification failed.",
            ),
          );
          const dismissRow = makeElement(doc, "div", "zrcopilot-card-actions");
          dismissRow.append(
            makeButton(doc, "Dismiss", "zrcopilot-link-button", () =>
              organizerService.dismissItem(item.id),
            ),
          );
          card.append(dismissRow);
        } else if (item.result) {
          const res = item.result;
          if (res.collection) {
            card.append(
              makeElement(
                doc,
                "div",
                "zrcopilot-card-note",
                `Suggested: ${res.collection.path} (${Math.round(res.collection.confidence * 100)}%) — ${res.collection.reason || "Best match"}`,
              ),
            );
          } else {
            card.append(
              makeElement(
                doc,
                "div",
                "zrcopilot-card-note",
                "No existing collection matched with high confidence.",
              ),
            );
          }
          if (res.alternative) {
            card.append(
              makeElement(
                doc,
                "div",
                "zrcopilot-card-meta",
                `Alternative: ${res.alternative.path} (${Math.round(res.alternative.confidence * 100)}%)`,
              ),
            );
          }
          if (res.warnings.length) {
            card.append(
              makeElement(
                doc,
                "div",
                "zrcopilot-card-meta",
                res.warnings.join(" "),
              ),
            );
          }

          if (state.collections.length) {
            const selectRow = makeElement(doc, "div", "zrcopilot-select-row");
            selectRow.append(
              makeElement(doc, "span", "zrcopilot-muted-label", "Folder:"),
            );
            const select = makeElement(doc, "select", "zrcopilot-select");
            const noneOpt = makeElement(doc, "option", "", "(tags only)");
            noneOpt.value = "";
            select.append(noneOpt);
            for (const col of state.collections) {
              const opt = makeElement(doc, "option", "", col.path);
              opt.value = col.path;
              select.append(opt);
            }
            select.value = item.selectedPath;
            select.addEventListener("change", () =>
              organizerService.setSelectedPath(item.id, select.value),
            );
            selectRow.append(select);
            card.append(selectRow);
          }

          if (res.tags.length) {
            const tagRow = makeElement(doc, "div", "zrcopilot-tag-row");
            for (const tag of res.tags) {
              tagRow.append(makeElement(doc, "span", "zrcopilot-tag", tag));
            }
            card.append(tagRow);
          }

          if (res.suggestedNewCollection) {
            const newCol = res.suggestedNewCollection;
            const full = newCol.parentPath
              ? `${newCol.parentPath} / ${newCol.name}`
              : newCol.name;
            card.append(
              makeElement(
                doc,
                "div",
                "zrcopilot-card-meta",
                `New folder idea: "${full}" — ${newCol.reason}`,
              ),
            );
          }

          const actionRow = makeElement(doc, "div", "zrcopilot-card-actions");
          const applying = item.status === "applying";
          const acceptBtn = makeButton(
            doc,
            applying ? "Applying…" : "Accept",
            "zrcopilot-button zrcopilot-button-primary zrcopilot-button-sm",
            () => void organizerService.applyItem(item.id, { createNew: false }),
          );
          acceptBtn.disabled = applying;
          actionRow.append(acceptBtn);

          if (res.suggestedNewCollection) {
            const createBtn = makeButton(
              doc,
              "Create & Accept",
              "zrcopilot-button zrcopilot-button-sm",
              () => void organizerService.applyItem(item.id, { createNew: true }),
            );
            createBtn.disabled = applying;
            actionRow.append(createBtn);
          }
          const dismissBtn = makeButton(
            doc,
            "Dismiss",
            "zrcopilot-link-button",
            () => organizerService.dismissItem(item.id),
          );
          dismissBtn.disabled = applying;
          actionRow.append(dismissBtn);
          card.append(actionRow);
        }

        orgQueueEl.append(card);
      }
    }

    orgHistoryEl.replaceChildren();
    if (state.history.length) {
      orgHistoryEl.append(
        makeElement(doc, "div", "zrcopilot-section-title", "Recent changes"),
      );
      for (const rec of state.history.slice(0, 8)) {
        const row = makeElement(doc, "div", "zrcopilot-history-row");
        const detail = [
          rec.collectionPath ? `→ ${rec.collectionPath}` : "",
          rec.addedTags.length ? `+${rec.addedTags.join(", ")}` : "",
          rec.autoApplied ? "(auto)" : "",
        ]
          .filter(Boolean)
          .join(" ");
        const textBox = makeElement(doc, "div", "zrcopilot-history-text");
        textBox.append(
          makeElement(doc, "div", "zrcopilot-history-title", rec.title),
          makeElement(
            doc,
            "div",
            "zrcopilot-card-meta",
            rec.undone ? "Undone" : detail || "No changes",
          ),
        );
        row.append(textBox);
        if (!rec.undone) {
          row.append(
            makeButton(doc, "Undo", "zrcopilot-link-button", () =>
              void organizerService.undoAction(rec.id),
            ),
          );
        }
        orgHistoryEl.append(row);
      }
    }
  };

  const renderDiscover = () => {
    const state = discoveryService.getSnapshot();
    if (discInput.value !== state.query) {
      discInput.value = state.query;
    }
    discAiToggle.checked = state.useAiAssist;
    discSearchBtn.textContent = state.busy ? "Stop" : "Search";
    discSearchBtn.classList.toggle("zrcopilot-button-danger", state.busy);

    discBanners.replaceChildren();
    if (state.error) {
      discBanners.append(
        makeElement(
          doc,
          "div",
          "zrcopilot-banner zrcopilot-banner-warning",
          state.error,
        ),
      );
    }
    if (state.status) {
      discBanners.append(
        makeElement(
          doc,
          "div",
          "zrcopilot-banner zrcopilot-banner-info",
          state.status,
        ),
      );
    }
    if (state.expandedQueries.length > 1) {
      discBanners.append(
        makeElement(
          doc,
          "div",
          "zrcopilot-card-meta zrcopilot-query-note",
          `Queries: ${state.expandedQueries.join(" · ")}`,
        ),
      );
    }
    if (state.sourceErrors.length) {
      discBanners.append(
        makeElement(
          doc,
          "div",
          "zrcopilot-banner zrcopilot-banner-warning",
          `Some sources failed: ${state.sourceErrors.slice(0, 2).join(" ")}`,
        ),
      );
    }

    discResultsEl.replaceChildren();
    if (!state.results.length && !state.busy) {
      const emptyCard = makeElement(doc, "div", "zrcopilot-empty-inline");
      emptyCard.append(
        makeElement(doc, "strong", "", "Search open scholarly databases"),
        makeElement(
          doc,
          "p",
          "",
          "Results come directly from OpenAlex, Crossref, and arXiv — never invented by AI. Legal open-access PDFs are attached automatically when available.",
        ),
      );
      discResultsEl.append(emptyCard);
      return;
    }

    for (const paper of state.results) {
      const card = makeElement(doc, "div", "zrcopilot-card");
      card.append(makeElement(doc, "div", "zrcopilot-card-title", paper.title));

      const metaParts = [
        paper.creators.slice(0, 3).join(", ") +
          (paper.creators.length > 3 ? " et al." : ""),
        paper.year,
        paper.venue,
        paper.citationCount !== null ? `${paper.citationCount} cit.` : "",
      ].filter(Boolean);
      if (metaParts.length) {
        card.append(
          makeElement(doc, "div", "zrcopilot-card-meta", metaParts.join(" · ")),
        );
      }

      const badges = makeElement(doc, "div", "zrcopilot-tag-row");
      badges.append(
        makeElement(doc, "span", "zrcopilot-badge", paper.source),
      );
      if (paper.oaPdfUrl) {
        badges.append(
          makeElement(
            doc,
            "span",
            "zrcopilot-badge zrcopilot-badge-success",
            "OA PDF",
          ),
        );
      }
      if (paper.inLibrary) {
        badges.append(
          makeElement(
            doc,
            "span",
            "zrcopilot-badge zrcopilot-badge-accent",
            "In library",
          ),
        );
      }
      card.append(badges);

      if (paper.whyRelevant) {
        card.append(
          makeElement(
            doc,
            "div",
            "zrcopilot-card-note",
            `Why relevant: ${paper.whyRelevant}`,
          ),
        );
      } else if (paper.abstract) {
        card.append(
          makeElement(
            doc,
            "div",
            "zrcopilot-card-abstract",
            paper.abstract.slice(0, 220) +
              (paper.abstract.length > 220 ? "…" : ""),
          ),
        );
      }

      const actionRow = makeElement(doc, "div", "zrcopilot-card-actions");
      const importing = state.importingIds.includes(paper.id);
      if (paper.inLibrary) {
        const key = paper.importedItemKey ?? paper.libraryItemKey;
        if (key) {
          actionRow.append(
            makeButton(
              doc,
              "Ask AI",
              "zrcopilot-button zrcopilot-button-sm",
              () => void panelStore.addPaperByKey(key),
            ),
          );
        }
      } else {
        const addBtn = makeButton(
          doc,
          importing
            ? "Adding…"
            : paper.oaPdfUrl
              ? "Add + OA PDF"
              : "Add metadata",
          "zrcopilot-button zrcopilot-button-primary zrcopilot-button-sm",
          () => void discoveryService.importPaper(paper.id, true),
        );
        addBtn.disabled = importing;
        actionRow.append(addBtn);
      }

      const externalUrl =
        paper.doi ? `https://doi.org/${paper.doi}` : paper.url;
      if (externalUrl && /^https?:\/\//i.test(externalUrl)) {
        actionRow.append(
          makeButton(doc, "Open ↗", "zrcopilot-link-button", () =>
            openExternalUrl(externalUrl),
          ),
        );
      }

      card.append(actionRow);
      discResultsEl.append(card);
    }
  };

  const render = () => {
    const state = panelStore.getSnapshot();
    renderCompanion();
    renderFocusTimer();

    for (const [tab, button] of tabButtons) {
      const selected = state.activeTab === tab;
      button.setAttribute("aria-selected", String(selected));
      button.classList.toggle("zrcopilot-tab-active", selected);
    }

    historyButton.classList.toggle(
      "zrcopilot-icon-button-active",
      state.historyOpen,
    );
    historyButton.setAttribute("aria-expanded", String(state.historyOpen));

    if (state.activeTab === "organize") {
      renderOrganize();
      companionDock.classList.add("zrcopilot-companion-dock-corner");
      companionBubble.classList.remove("zrcopilot-companion-bubble-ask");
      if (companionBubble.parentElement !== companionDock) {
        companionDock.insertBefore(companionBubble, companionDock.firstChild);
      }
      if (body.firstElementChild !== organizeView) {
        body.replaceChildren(organizeView, companionDock);
      } else if (companionDock.parentElement !== body) {
        body.append(companionDock);
      }
      return;
    }

    if (state.activeTab === "discover") {
      renderDiscover();
      companionDock.classList.add("zrcopilot-companion-dock-corner");
      companionBubble.classList.remove("zrcopilot-companion-bubble-ask");
      if (companionBubble.parentElement !== companionDock) {
        companionDock.insertBefore(companionBubble, companionDock.firstChild);
      }
      if (body.firstElementChild !== discoverView) {
        body.replaceChildren(discoverView, companionDock);
      } else if (companionDock.parentElement !== body) {
        body.append(companionDock);
      }
      return;
    }

    companionDock.classList.remove("zrcopilot-companion-dock-corner");
    companionBubble.classList.add("zrcopilot-companion-bubble-ask");
    if (companionBubble.parentElement !== composer) {
      composer.append(companionBubble);
    }
    if (companionDock.parentElement !== companionSlotAsk) {
      companionSlotAsk.append(companionDock);
    }
    if (body.firstElementChild !== askView) {
      body.replaceChildren(askView);
    }
    renderHistory(state);
    empty.hidden = state.messages.length > 0 || state.chips.length > 0;

    const liveIds = new Set(state.messages.map((message) => message.id));
    for (const [id, entry] of messageRows) {
      if (!liveIds.has(id)) {
        cancelTimeout(entry.copyTimer ?? null);
        entry.row.remove();
        messageRows.delete(id);
      }
    }
    const lastMessage = state.messages[state.messages.length - 1];
    for (const message of state.messages) {
      let entry = messageRows.get(message.id);
      if (!entry) {
        entry = createMessageRow(doc, message);
        messageRows.set(message.id, entry);
        messages.append(entry.row);
      }
      const isStreamingThisMessage =
        state.isStreaming && lastMessage?.id === message.id;
      updateMessageRow(doc, entry, message, isStreamingThisMessage);
    }
    const scrollKey = `${state.activeConversationId}:${state.messages.length}:${lastMessage?.content.length ?? 0}`;
    if (scrollKey !== lastScrollKey) {
      lastScrollKey = scrollKey;
      messages.scrollTop = messages.scrollHeight;
    }

    status.replaceChildren();
    for (const [text, kind] of [
      [state.notice, "info"],
      [state.status, "warning"],
      [state.lastSavedNote, "success"],
    ] as const) {
      if (text) {
        status.append(
          makeElement(
            doc,
            "div",
            `zrcopilot-banner zrcopilot-banner-${kind}`,
            text,
          ),
        );
      }
    }

    chips.replaceChildren();
    chips.hidden = state.chips.length === 0;
    for (const chip of state.chips) {
      const item = makeElement(doc, "div", "zrcopilot-chip");
      item.append(
        makeElement(
          doc,
          "span",
          "zrcopilot-chip-icon",
          chip.kind === "selection" ? "❝" : "▤",
        ),
        makeElement(
          doc,
          "span",
          "zrcopilot-chip-title",
          chip.kind === "selection"
            ? `${chip.pageLabel || "PDF"} · ${chip.paper.title || "selected passage"}`
            : chip.paper.title || "Untitled item",
        ),
        makeButton(
          doc,
          "×",
          "zrcopilot-chip-remove",
          () => panelStore.removeChip(chip.id),
          "Remove context",
        ),
      );
      chips.append(item);
    }

    quickActionsRow.hidden = state.chips.length === 0;
    for (const btn of quickActionButtons) {
      btn.disabled = state.isStreaming || state.busyAddingContext;
    }

    preview.hidden = !state.contextPreview;
    previewToggle.textContent = state.contextPreview
      ? "Hide preview"
      : "What will be sent?";
    if (state.contextPreview) {
      const built = buildAskMessages({
        chips: state.chips,
        history: state.messages
          .filter((message) => !message.error && !message.stopped)
          .map((message) => ({ role: message.role, content: message.content })),
        question: state.draft.trim() || "(your question will go here)",
      });
      previewPre.textContent = built.messages[0].content;
    }

    addItemsButton.disabled = state.busyAddingContext || state.isStreaming;
    if (textarea.value !== state.draft) textarea.value = state.draft;
    textarea.placeholder = state.chips.length
      ? "Ask about the attached context…"
      : "Ask a question, or attach a passage / paper first…";
    sendButton.textContent = state.isStreaming ? "■ Stop" : "Send";
    sendButton.classList.toggle("zrcopilot-button-danger", state.isStreaming);
    sendButton.disabled = !state.isStreaming && !state.draft.trim();

    const canRetry =
      !state.isStreaming &&
      lastMessage?.role === "assistant" &&
      Boolean(lastMessage.error || lastMessage.stopped);
    retryButton.hidden = !canRetry;
    newChatButton.hidden = state.messages.length === 0 || state.isStreaming;
  };

  focusTimerService.init();
  focusTimerService.syncNow();
  companionService.init();
  companionService.notifyPanelOpened();
  render();
  const onPanelActivity = (event: Event) => {
    const target = event.target as Node | null;
    if (
      focusPopoverOpen &&
      target &&
      !focusPopover.contains(target) &&
      !focusDurationBtn.contains(target)
    ) {
      focusPopoverOpen = false;
      focusTimerService.clearValidationError();
      renderFocusTimer();
    }
    if (
      target &&
      (companion.contains(target) || companionBubble.contains(target))
    ) {
      return;
    }
    companionService.notifyActivity();
  };
  panel.addEventListener("pointerdown", onPanelActivity);
  const unsubPanel = panelStore.subscribe(render);
  const unsubOrg = organizerService.subscribe(render);
  const unsubDisc = discoveryService.subscribe(render);
  const unsubCompanion = companionService.subscribe(render);
  const unsubFocus = focusTimerService.subscribe(renderFocusTimer);
  const unsubscribe = () => {
    panel.removeEventListener("pointerdown", onPanelActivity);
    unsubPanel();
    unsubOrg();
    unsubDisc();
    unsubCompanion();
    unsubFocus();
  };
  mounts.set(container, {
    unsubscribe,
    dispose: () => {
      for (const entry of messageRows.values()) {
        cancelTimeout(entry.copyTimer ?? null);
      }
      messageRows.clear();
      container.replaceChildren();
    },
  });
  void panelStore.refreshProviderLabel();
}

export function unmountSidePanel(container: Element): void {
  const mount = mounts.get(container);
  if (mount) {
    mount.unsubscribe();
    mount.dispose();
    mounts.delete(container);
  }
}
