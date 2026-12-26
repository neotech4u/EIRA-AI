import { PREF_PANE_ID } from "../constants";
import { panelStore, type PanelState, type PanelTab } from "./store";

interface Mount {
  unsubscribe: () => void;
  dispose: () => void;
}

const mounts = new WeakMap<Element, Mount>();
const XHTML_NS = "http://www.w3.org/1999/xhtml";

function makeElement<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = doc.createElementNS(XHTML_NS, tag) as HTMLElementTagNameMap[K];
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

function renderPlainMessage(doc: Document, message: PanelState["messages"][number]) {
  const row = makeElement(
    doc,
    "div",
    `zrcopilot-message zrcopilot-message-${message.role}${
      message.error ? " zrcopilot-message-error" : ""
    }`,
  );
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
    row.append(makeElement(doc, "div", "zrcopilot-user-bubble", message.content));
  } else {
    const assistant = makeElement(doc, "div", "zrcopilot-assistant");
    assistant.append(makeElement(doc, "div", "zrcopilot-assistant-avatar", "✦"));
    const content = makeElement(doc, "div", "zrcopilot-assistant-body");
    content.textContent = message.content || "Thinking…";
    content.style.whiteSpace = "pre-wrap";
    assistant.append(content);
    row.append(assistant);
  }
  return row;
}

/**
 * Mount a small native XHTML UI into Zotero's XUL window. React's root renderer
 * does not reliably hydrate in every Zotero 11 chrome window, so this keeps the
 * dock independent of React while retaining the same provider/store behavior.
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
  companionImg.src = `chrome://zrcopilot/content/icons/favicon@0.5x.png`;
  companionImg.alt = "EIRA AI companion";
  companion.append(companionImg);
  brand.append(companion, makeElement(doc, "span", "zrcopilot-brand-name", "EIRA AI"));

  const actions = makeElement(doc, "div", "zrcopilot-header-actions");
  actions.append(
    makeButton(doc, "⚙", "zrcopilot-icon-button", () => {
      Zotero.Utilities.Internal.openPreferences(PREF_PANE_ID);
    }, "Settings"),
    makeButton(doc, "✕", "zrcopilot-icon-button", options.onClose, "Close side panel"),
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
  const composer = makeElement(doc, "div", "zrcopilot-composer");
  const toolRow = makeElement(doc, "div", "zrcopilot-composer-tools");
  toolRow.append(
    makeButton(
      doc,
      "＋ Add selected items",
      "zrcopilot-link-button",
      () => void panelStore.addSelectedLibraryItems(),
    ),
    makeElement(doc, "span", "zrcopilot-kbd-hint", "Enter to send · Shift+Enter for newline"),
  );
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
      activateSend();
    }
  });
  const sendButton = makeButton(
    doc,
    "Send",
    "zrcopilot-button zrcopilot-button-primary zrcopilot-send",
  );
  sendButton.type = "submit";
  sendButton.addEventListener("mousedown", (event) => {
    if (event.button === 0) activateSend();
  });
  sendButton.addEventListener("click", (event) => {
    event.preventDefault();
    activateSend();
  });
  inputRow.append(textarea, sendButton);
  composer.append(chips, toolRow, inputRow);
  askView.append(messages, empty, status, composer);

  const placeholder = makeElement(doc, "div", "zrcopilot-placeholder");
  const renderPlaceholder = (tab: PanelTab) => {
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
    const button = makeButton(doc, label, "zrcopilot-tab", () => panelStore.setActiveTab(tab));
    button.setAttribute("role", "tab");
    tabButtons.set(tab, button);
    tabs.append(button);
  });

  panel.append(header, tabs, body);
  container.replaceChildren(panel);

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
    messages.replaceChildren(
      ...state.messages.map((message) => renderPlainMessage(doc, message)),
    );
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
    for (const chip of state.chips) {
      const item = makeElement(doc, "div", "zrcopilot-chip");
      item.append(
        makeElement(doc, "span", "zrcopilot-chip-icon", chip.kind === "selection" ? "❝" : "▤"),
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

    if (textarea.value !== state.draft) textarea.value = state.draft;
    textarea.disabled = state.isStreaming;
    sendButton.textContent = state.isStreaming ? "■ Stop" : "Send";
    sendButton.classList.toggle("zrcopilot-button-danger", state.isStreaming);
    sendButton.disabled = !state.isStreaming && !state.draft.trim();
    if (state.isStreaming) textarea.disabled = false;
  };

  render();
  const unsubscribe = panelStore.subscribe(render);
  mounts.set(container, { unsubscribe, dispose: () => container.replaceChildren() });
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
