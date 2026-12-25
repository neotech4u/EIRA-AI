import {
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { renderMarkdown } from "../../core/markdown";
import { buildAskMessages } from "../../core/prompt";
import { panelStore } from "../store";

function ChipIcon({ kind }: { kind: "selection" | "paper" }) {
  return (
    <span className="zrcopilot-chip-icon" aria-hidden="true">
      {kind === "selection" ? "❝" : "▤"}
    </span>
  );
}

export function AskTab() {
  const state = useSyncExternalStore(panelStore.subscribe, panelStore.getSnapshot);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const messagesRef = useRef<HTMLDivElement | null>(null);
  const lastChipCount = useRef(0);

  useEffect(() => {
    if (state.chips.length > lastChipCount.current) {
      textareaRef.current?.focus();
    }
    lastChipCount.current = state.chips.length;
  }, [state.chips.length]);

  useEffect(() => {
    const node = messagesRef.current;
    if (node) {
      node.scrollTop = node.scrollHeight;
    }
  }, [state.messages]);

  const previewText = useMemo(() => {
    if (!state.contextPreview) return "";
    const built = buildAskMessages({
      chips: state.chips,
      history: state.messages
        .filter((message) => !message.error && !message.stopped)
        .map((message) => ({ role: message.role, content: message.content })),
      question: state.draft.trim() || "(your question will go here)",
    });
    return built.messages[0].content;
  }, [state.contextPreview, state.chips, state.messages, state.draft]);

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
    Boolean(lastAssistant && !lastAssistant.error && !lastAssistant.stopped && lastAssistant.content.trim());

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      if (!state.isStreaming) {
        void panelStore.send();
      }
    }
  };

  const fillDemoPrompt = () => {
    panelStore.setDraft(
      "Summarize the key points of the attached sources and note anything that is unclear.",
    );
    textareaRef.current?.focus();
  };

  return (
    <div className="zrcopilot-ask">
      <div className="zrcopilot-messages" ref={messagesRef} aria-live="polite">
        {state.messages.length === 0 && (
          <div className="zrcopilot-empty">
            <div className="zrcopilot-empty-mark" aria-hidden="true">
              ✦
            </div>
            <h2>Ask while you read</h2>
            <p>
              Select text in a PDF and click <strong>✦ Ask AI</strong>, or attach
              papers from your library. Nothing is sent until you press Send.
            </p>
            <div className="zrcopilot-empty-actions">
              <button
                type="button"
                className="zrcopilot-button zrcopilot-button-primary"
                disabled={state.busyAddingContext}
                onClick={() => void panelStore.addSelectedLibraryItems()}
              >
                ＋ Add selected library items
              </button>
              <button
                type="button"
                className="zrcopilot-button"
                onClick={fillDemoPrompt}
              >
                Insert a sample question
              </button>
            </div>
            <p className="zrcopilot-hint">
              Tip: choose <strong>Mock / demo</strong> in Settings to try the
              interface without an API key.
            </p>
          </div>
        )}

        {state.messages.map((message) => (
          <div
            key={message.id}
            className={`zrcopilot-message zrcopilot-message-${message.role}${
              message.error ? " zrcopilot-message-error" : ""
            }`}
          >
            {message.role === "user" ? (
              <>
                {message.contextLabels && message.contextLabels.length > 0 && (
                  <div className="zrcopilot-message-context">
                    Context: {message.contextLabels.join(", ")}
                  </div>
                )}
                <div className="zrcopilot-user-bubble">{message.content}</div>
              </>
            ) : (
              <div className="zrcopilot-assistant">
                <div className="zrcopilot-assistant-avatar" aria-hidden="true">
                  ✦
                </div>
                <div className="zrcopilot-assistant-body">
                  {message.content ? (
                    <div
                      className="zrcopilot-markdown"
                      // renderMarkdown escapes all HTML before adding its fixed tags.
                      dangerouslySetInnerHTML={{
                        __html: renderMarkdown(message.content),
                      }}
                    />
                  ) : (
                    <div className="zrcopilot-thinking">
                      <span />
                      <span />
                      <span />
                      Thinking…
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      {state.notice && (
        <div className="zrcopilot-banner zrcopilot-banner-info" role="status">
          {state.notice}
        </div>
      )}
      {state.status && (
        <div className="zrcopilot-banner zrcopilot-banner-warning" role="alert">
          {state.status}
        </div>
      )}
      {state.lastSavedNote && (
        <div className="zrcopilot-banner zrcopilot-banner-success" role="status">
          {state.lastSavedNote}
        </div>
      )}

      <div className="zrcopilot-composer">
        {state.chips.length > 0 && (
          <div className="zrcopilot-chips" aria-label="Attached context">
            {state.chips.map((chip) => (
              <div
                key={chip.id}
                className="zrcopilot-chip"
                title={
                  chip.kind === "selection"
                    ? `“${chip.selectedText.slice(0, 500)}”`
                    : chip.paper.title
                }
              >
                <ChipIcon kind={chip.kind} />
                <div className="zrcopilot-chip-text">
                  <span className="zrcopilot-chip-label">
                    {chip.kind === "selection" ? "Selected passage" : "Paper"}
                  </span>
                  <span className="zrcopilot-chip-title">
                    {chip.kind === "selection"
                      ? `${chip.pageLabel || "PDF"} · ${chip.paper.title || "this PDF"}`
                      : chip.paper.title || "Untitled item"}
                  </span>
                </div>
                <button
                  type="button"
                  className="zrcopilot-chip-remove"
                  aria-label="Remove context"
                  title="Remove context"
                  onClick={() => panelStore.removeChip(chip.id)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}

        {state.contextPreview && (
          <div className="zrcopilot-preview">
            <div className="zrcopilot-preview-title">What will be sent</div>
            <pre>{previewText}</pre>
          </div>
        )}

        <div className="zrcopilot-composer-tools">
          <button
            type="button"
            className="zrcopilot-link-button"
            disabled={state.busyAddingContext || state.isStreaming}
            onClick={() => void panelStore.addSelectedLibraryItems()}
            title="Attach the items currently selected in the Zotero library"
          >
            ＋ Add selected items
          </button>
          <button
            type="button"
            className="zrcopilot-link-button"
            onClick={() => panelStore.toggleContextPreview()}
          >
            {state.contextPreview ? "Hide preview" : "What will be sent?"}
          </button>
        </div>

        <div className="zrcopilot-input-row">
          <textarea
            ref={textareaRef}
            className="zrcopilot-textarea"
            placeholder={
              state.chips.length
                ? "Ask about the attached context…"
                : "Ask a question, or attach a passage / paper first…"
            }
            rows={3}
            value={state.draft}
            onChange={(event) => panelStore.setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            aria-label="Question"
          />
          {state.isStreaming ? (
            <button
              type="button"
              className="zrcopilot-button zrcopilot-button-danger zrcopilot-send"
              onClick={() => panelStore.stop()}
            >
              ■ Stop
            </button>
          ) : (
            <button
              type="button"
              className="zrcopilot-button zrcopilot-button-primary zrcopilot-send"
              disabled={!state.draft.trim()}
              onClick={() => void panelStore.send()}
            >
              Send
            </button>
          )}
        </div>

        <div className="zrcopilot-composer-footer">
          <span className="zrcopilot-kbd-hint">Enter to send · Shift+Enter for a new line</span>
          <div className="zrcopilot-footer-actions">
            {canRetry && (
              <button
                type="button"
                className="zrcopilot-link-button"
                onClick={() => void panelStore.retryLast()}
              >
                ↻ Retry
              </button>
            )}
            {canSave && (
              <button
                type="button"
                className="zrcopilot-link-button"
                onClick={() => void panelStore.saveLastAnswer()}
              >
                Save as note
              </button>
            )}
            {state.messages.length > 0 && !state.isStreaming && (
              <button
                type="button"
                className="zrcopilot-link-button"
                onClick={() => panelStore.newChat()}
              >
                New chat
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
