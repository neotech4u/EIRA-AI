import { config } from "../../package.json";
import { PREF_PANE_ID } from "../constants";
import { renderMarkdown } from "../core/markdown";
import { buildAskMessages } from "../core/prompt";
import { panelStore, type PanelState, type PanelTab } from "./store";

interface Mount {
  unsubscribe: () => void;
  dispose: () => void;
}

interface MessageRow {
  row: HTMLElement;
  body: HTMLElement;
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
  const Parser = (doc.defaultView as any)?.DOMParser ?? DOMParser;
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
  } else {
    const assistant = makeElement(doc, "div", "zrcopilot-assistant");
    assistant.append(
      makeElement(doc, "div", "zrcopilot-assistant-avatar", "✦"),
    );
    body = makeElement(doc, "div", "zrcopilot-assistant-body");
    assistant.append(body);
    row.append(assistant);
  }
  return { row, body, renderedKey: "" };
}

function updateMessageRow(
  doc: Document,
  entry: MessageRow,
  message: PanelState["messages"][number],
): void {
  const className = `zrcopilot-message zrcopilot-message-${message.role}${
    message.error ? " zrcopilot-message-error" : ""
  }`;
  if (entry.row.className !== className) {
    entry.row.className = className;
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
 * Mount a native XHTML UI into Zotero's XUL window. React's root renderer does
 * not reliably hydrate in every Zotero 11 chrome window, so this keeps the dock
 * independent of React while supporting the full Ask panel store behavior.
 */
export function mountSidePanel(
  container: Element,
  options: { onClose: () => void },
): void {
  const doc = container.ownerDocument;
  const panel = makeElement(doc, "div", "zrcopilot-panel");
  panel.setAttribute("data-testid", "zrcopilot-panel");

  const header = makeElement(doc, "div", "zrcopilot-header");
  const brand = makeElement(doc, "div", "zrcopilot-brand");
  const companion = makeElement(doc, "div", "zrcopilot-companion");
  const companionImg = makeElement(doc, "img", "zrcopilot-companion-image");
  companionImg.src = `chrome://${config.addonRef}/content/icons/favicon@0.5x.png`;
  companionImg.alt = "EIRA AI companion";
  companion.append(companionImg);
  brand.append(
    companion,
    makeElement(doc, "span", "zrcopilot-brand-name", "EIRA AI"),
  );

  const actions = makeElement(doc, "div", "zrcopilot-header-actions");
  actions.append(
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

  const tabs = makeElement(doc, "div", "zrcopilot-tabs");
  const tabButtons = new Map<PanelTab, HTMLButtonElement>();
  const body = makeElement(doc, "div", "zrcopilot-panel-body");
  const askView = makeElement(doc, "div", "zrcopilot-ask");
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
  const previewTitle = makeElement(
    doc,
    "div",
    "zrcopilot-preview-title",
    "What will be sent",
  );
  const previewPre = makeElement(doc, "pre");
  preview.append(previewTitle, previewPre);
  const composer = makeElement(doc, "div", "zrcopilot-composer");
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
  // In Zotero 11 XUL windows, focus/blur during mousedown can occasionally swallow
  // a submit button click event; handle mousedown when enabled with a debounce.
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
  const saveButton = makeButton(
    doc,
    "Save as note",
    "zrcopilot-link-button",
    () => void panelStore.saveLastAnswer(),
  );
  const newChatButton = makeButton(
    doc,
    "New chat",
    "zrcopilot-link-button",
    () => panelStore.newChat(),
  );
  footerActions.append(retryButton, saveButton, newChatButton);
  footer.append(footerActions);

  composer.append(chips, preview, toolRow, inputRow, footer);
  askView.append(messages, empty, status, composer);

  const placeholder = makeElement(doc, "div", "zrcopilot-placeholder");
  let renderedPlaceholderTab: PanelTab | null = null;
  const renderPlaceholder = (tab: PanelTab) => {
    if (renderedPlaceholderTab === tab) return;
    renderedPlaceholderTab = tab;
    placeholder.replaceChildren();
    const content =
      tab === "organize"
        ? [
            "▤",
            "Organize your library",
            "The review queue for collection and reusable-tag suggestions is planned for a future EIRA update.",
          ]
        : [
            "⌕",
            "Discover literature",
            "Search and import scholarly papers is planned for a future EIRA update.",
          ];
    placeholder.append(
      makeElement(doc, "div", "zrcopilot-placeholder-mark", content[0]),
      makeElement(doc, "h2", "", content[1]),
      makeElement(doc, "p", "", content[2]),
    );
  };

  (["ask", "organize", "discover"] as PanelTab[]).forEach((tab) => {
    const label = tab[0].toUpperCase() + tab.slice(1);
    const button = makeButton(doc, label, "zrcopilot-tab", () =>
      panelStore.setActiveTab(tab),
    );
    button.setAttribute("role", "tab");
    tabButtons.set(tab, button);
    tabs.append(button);
  });

  panel.append(header, tabs, body);
  container.replaceChildren(panel);

  const messageRows = new Map<string, MessageRow>();

  const render = () => {
    const state = panelStore.getSnapshot();
    for (const [tab, button] of tabButtons) {
      const selected = state.activeTab === tab;
      button.setAttribute("aria-selected", String(selected));
      button.classList.toggle("zrcopilot-tab-active", selected);
    }

    if (state.activeTab !== "ask") {
      renderPlaceholder(state.activeTab);
      if (body.firstElementChild !== placeholder) {
        body.replaceChildren(placeholder);
      }
      return;
    }

    if (body.firstElementChild !== askView) {
      body.replaceChildren(askView);
    }
    empty.hidden = state.messages.length > 0 || state.chips.length > 0;

    const liveIds = new Set(state.messages.map((message) => message.id));
    for (const [id, entry] of messageRows) {
      if (!liveIds.has(id)) {
        entry.row.remove();
        messageRows.delete(id);
      }
    }
    for (const message of state.messages) {
      let entry = messageRows.get(message.id);
      if (!entry) {
        entry = createMessageRow(doc, message);
        messageRows.set(message.id, entry);
        messages.append(entry.row);
      }
      updateMessageRow(doc, entry, message);
    }
    messages.scrollTop = messages.scrollHeight;

    status.replaceChildren();
    for (const [text, kind] of [
      [state.notice, "info"],
      [state.status, "warning"],
      [state.lastSavedNote, "success"],
    ] as const) {
      if (text) {
        const banner = makeElement(
          doc,
          "div",
          `zrcopilot-banner zrcopilot-banner-${kind}`,
          text,
        );
        status.append(banner);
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

    const lastMessage = state.messages[state.messages.length - 1];
    const canRetry =
      !state.isStreaming &&
      lastMessage?.role === "assistant" &&
      Boolean(lastMessage.error || lastMessage.stopped);
    const lastAssistant = [...state.messages]
      .reverse()
      .find((message) => message.role === "assistant");
    const canSave =
      !state.isStreaming &&
      Boolean(
        lastAssistant &&
          !lastAssistant.error &&
          !lastAssistant.stopped &&
          lastAssistant.content.trim(),
      );
    retryButton.hidden = !canRetry;
    saveButton.hidden = !canSave;
    newChatButton.hidden = state.messages.length === 0 || state.isStreaming;
  };

  render();
  const unsubscribe = panelStore.subscribe(render);
  mounts.set(container, {
    unsubscribe,
    dispose: () => container.replaceChildren(),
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
