export type TimerHandle = number | ReturnType<typeof setTimeout>;

interface TimerApi {
  setTimeout: (fn: () => void, ms: number) => TimerHandle;
  clearTimeout: (handle: TimerHandle) => void;
}

let cachedTimerApi: TimerApi | null = null;

function resolveTimerApi(): TimerApi | null {
  if (cachedTimerApi) return cachedTimerApi;

  const globalObj = globalThis as Record<string, any>;
  if (
    typeof globalObj.setTimeout === "function" &&
    typeof globalObj.clearTimeout === "function"
  ) {
    cachedTimerApi = {
      setTimeout: (fn, ms) => globalObj.setTimeout(fn, ms),
      clearTimeout: (handle) => globalObj.clearTimeout(handle),
    };
    return cachedTimerApi;
  }

  // Zotero 11 bootstrap sandboxes do not always expose DOM setTimeout directly.
  // Prefer Firefox's Timer.sys.mjs module, then fall back to the main window.
  try {
    const cu = globalObj.ChromeUtils;
    if (cu && typeof cu.importESModule === "function") {
      const mod = cu.importESModule("resource://gre/modules/Timer.sys.mjs");
      if (
        typeof mod?.setTimeout === "function" &&
        typeof mod?.clearTimeout === "function"
      ) {
        cachedTimerApi = {
          setTimeout: (fn, ms) => mod.setTimeout(fn, ms),
          clearTimeout: (handle) => mod.clearTimeout(handle),
        };
        return cachedTimerApi;
      }
    }
  } catch {
    // Fall through to main window timers.
  }

  try {
    const win = globalObj.Zotero?.getMainWindow?.();
    if (
      win &&
      typeof win.setTimeout === "function" &&
      typeof win.clearTimeout === "function"
    ) {
      return {
        setTimeout: (fn, ms) => win.setTimeout(fn, ms),
        clearTimeout: (handle) => win.clearTimeout(handle),
      };
    }
  } catch {
    // Ignore window lookup errors in non-browser runtimes.
  }

  return null;
}

/**
 * Schedule a timeout safely across Node, DOM windows, and Zotero 11 bootstrap
 * sandboxes (where global setTimeout may be undefined).
 */
export function scheduleTimeout(fn: () => void, ms: number): TimerHandle | null {
  const api = resolveTimerApi();
  if (!api) return null;
  try {
    return api.setTimeout(fn, ms);
  } catch {
    return null;
  }
}

export function cancelTimeout(handle: TimerHandle | null | undefined): void {
  if (handle === null || handle === undefined) return;
  const api = resolveTimerApi();
  if (!api) return;
  try {
    api.clearTimeout(handle);
  } catch {
    // Ignore cleanup errors if the owning window already closed.
  }
}

/** Race a promise against a sandbox-safe timeout. */
export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let handle: TimerHandle | null = null;
  let timedOut = false;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    handle = scheduleTimeout(() => {
      timedOut = true;
      const err = new Error(message);
      err.name = "TimeoutError";
      reject(err);
    }, ms);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (!timedOut) {
      cancelTimeout(handle);
    }
  }
}
