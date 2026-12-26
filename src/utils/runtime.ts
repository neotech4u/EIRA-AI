/**
 * Safely resolve Web/DOM globals in Zotero 11's bootstrap sandbox, where
 * constructors like AbortController, DOMException, URLSearchParams, or fetch
 * may live on the main window instead of the sandbox global.
 */

function getGlobal(): Record<string, any> {
  return globalThis as Record<string, any>;
}

function getFallbackWindow(): Record<string, any> | undefined {
  try {
    return getGlobal().Zotero?.getMainWindow?.() as Record<string, any> | undefined;
  } catch {
    return undefined;
  }
}

/**
 * Copy missing Web/DOM globals from a Zotero main window onto the plugin
 * sandbox global. Functions that require a Window receiver are bound safely.
 */
export function installWebGlobals(win?: any): void {
  const target = getGlobal();
  const source: Record<string, any> | undefined = win ?? getFallbackWindow();
  if (!source) return;

  const constructors = [
    "AbortController",
    "AbortSignal",
    "DOMException",
    "DOMParser",
    "Headers",
    "Request",
    "Response",
    "TextDecoder",
    "TextEncoder",
    "URL",
    "URLSearchParams",
  ];
  for (const name of constructors) {
    if (target[name] === undefined && source[name] !== undefined) {
      target[name] = source[name];
    }
  }

  if (typeof target.fetch !== "function" && typeof source.fetch === "function") {
    target.fetch = source.fetch.bind(source);
  }
  if (
    typeof target.setTimeout !== "function" &&
    typeof source.setTimeout === "function"
  ) {
    target.setTimeout = source.setTimeout.bind(source);
  }
  if (
    typeof target.clearTimeout !== "function" &&
    typeof source.clearTimeout === "function"
  ) {
    target.clearTimeout = source.clearTimeout.bind(source);
  }
}

export interface AbortControllerLike {
  readonly signal: AbortSignal;
  abort(): void;
}

/** Create an AbortController that works even in minimal Zotero 11 sandboxes. */
export function createAbortController(): AbortControllerLike {
  const globalObj = getGlobal();
  const Ctor =
    globalObj.AbortController ?? getFallbackWindow()?.AbortController;
  if (typeof Ctor === "function") {
    return new Ctor() as AbortController;
  }

  // Last-resort minimal fallback so callers never crash with ReferenceError.
  let aborted = false;
  const listeners = new Set<() => void>();
  const signal = {
    get aborted() {
      return aborted;
    },
    reason: undefined as unknown,
    onabort: null,
    addEventListener(type: string, listener: () => void) {
      if (type === "abort") listeners.add(listener);
    },
    removeEventListener(type: string, listener: () => void) {
      if (type === "abort") listeners.delete(listener);
    },
    dispatchEvent() {
      return true;
    },
    throwIfAborted() {
      if (aborted) {
        const err = new Error("Request cancelled.");
        err.name = "AbortError";
        throw err;
      }
    },
  } as unknown as AbortSignal;

  return {
    signal,
    abort() {
      if (aborted) return;
      aborted = true;
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch {
          // Ignore listener errors.
        }
      }
      listeners.clear();
    },
  };
}
