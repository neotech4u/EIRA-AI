export interface SSEMessage {
  event?: string;
  data: string;
  id?: string;
}

/**
 * Incremental Server-Sent Events decoder. Pure and independent of fetch/streams
 * so it can be unit-tested in Node.
 */
export class SSEDecoder {
  private buffer = "";
  private eventName = "";
  private dataLines: string[] = [];
  private lastId: string | undefined;

  push(chunk: string): SSEMessage[] {
    if (!chunk) {
      return [];
    }
    this.buffer += chunk;
    const messages: SSEMessage[] = [];
    while (true) {
      const match = /\r\n|\r|\n/.exec(this.buffer);
      if (!match) {
        break;
      }
      // A trailing CR may be the first half of a CRLF split across chunks.
      if (match[0] === "\r" && match.index === this.buffer.length - 1) {
        break;
      }
      const line = this.buffer.slice(0, match.index);
      this.buffer = this.buffer.slice(match.index + match[0].length);
      const message = this.processLine(line);
      if (message) {
        messages.push(message);
      }
    }
    return messages;
  }

  flush(): SSEMessage[] {
    const messages: SSEMessage[] = [];
    if (this.buffer.length > 0) {
      const message = this.processLine(this.buffer.replace(/\r$/, ""));
      this.buffer = "";
      if (message) {
        messages.push(message);
      }
    }
    const message = this.dispatch();
    if (message) {
      messages.push(message);
    }
    return messages;
  }

  private processLine(line: string): SSEMessage | undefined {
    if (line === "") {
      return this.dispatch();
    }
    if (line.startsWith(":")) {
      return undefined;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }
    switch (field) {
      case "event":
        this.eventName = value;
        break;
      case "data":
        this.dataLines.push(value);
        break;
      case "id":
        this.lastId = value;
        break;
      default:
        break;
    }
    return undefined;
  }

  private dispatch(): SSEMessage | undefined {
    if (this.dataLines.length === 0) {
      this.eventName = "";
      return undefined;
    }
    const message: SSEMessage = {
      data: this.dataLines.join("\n"),
    };
    if (this.eventName) {
      message.event = this.eventName;
    }
    if (this.lastId !== undefined) {
      message.id = this.lastId;
    }
    this.dataLines = [];
    this.eventName = "";
    return message;
  }
}

export async function* iterateSSE(
  response: Response,
): AsyncGenerator<SSEMessage> {
  if (!response.body) {
    throw new Error("The provider returned an empty response stream.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const sse = new SSEDecoder();
  let completed = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        completed = true;
        break;
      }
      const text = decoder.decode(value, { stream: true });
      for (const message of sse.push(text)) {
        yield message;
      }
    }
    for (const message of sse.push(decoder.decode())) {
      yield message;
    }
    for (const message of sse.flush()) {
      yield message;
    }
  } finally {
    if (!completed) {
      try {
        void reader.cancel().catch(() => {
          // Ignore cancel errors when closing an aborted/stalled stream.
        });
      } catch {
        // Ignore synchronous cancel errors.
      }
    }
    try {
      reader.releaseLock();
    } catch {
      // Lock may already be released after cancel.
    }
  }
}

export async function readSSE(
  response: Response,
  onMessage: (message: SSEMessage) => void,
): Promise<void> {
  for await (const message of iterateSSE(response)) {
    onMessage(message);
  }
}
