/* EIRA AI bootstrap (Zotero 11).
 * Modelled on Zotero's official Make It Red example and the Zotero 11
 * developer documentation. Loads the bundled plugin into a sandbox and forwards
 * Zotero lifecycle hooks to the plugin instance.
 */

var chromeHandle;

function install() {}

async function startup({ rootURI }, reason) {
  var aomStartup = Components.classes[
    "@mozilla.org/addons/addon-manager-startup;1"
  ].getService(Components.interfaces.amIAddonManagerStartup);
  var manifestURI = Services.io.newURI(rootURI + "manifest.json");
  chromeHandle = aomStartup.registerChrome(manifestURI, [
    ["content", "__addonRef__", rootURI + "content/"],
  ]);

  // `_globalThis` is the global object of the plugin sandbox. Everything the
  // bundle assigns to it (such as `addon`) is reachable from bootstrap.
  const ctx = { rootURI };
  ctx._globalThis = ctx;

  // Ensure standard timers and Web globals exist in the Zotero 11 bootstrap
  // sandbox so async timeouts, AbortController, fetch, and Mock streaming never
  // throw ReferenceError.
  if (typeof ctx.setTimeout !== "function") {
    try {
      const { setTimeout, clearTimeout } = ChromeUtils.importESModule(
        "resource://gre/modules/Timer.sys.mjs",
      );
      ctx.setTimeout = setTimeout;
      ctx.clearTimeout = clearTimeout;
    } catch (error) {
      Zotero.debug(`[ZRCopilot] Could not load Timer.sys.mjs: ${String(error)}`);
    }
  }
  try {
    const win = Zotero.getMainWindow?.();
    if (win) {
      for (const name of [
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
      ]) {
        if (ctx[name] === undefined && win[name] !== undefined) {
          ctx[name] = win[name];
        }
      }
      if (typeof ctx.fetch !== "function" && typeof win.fetch === "function") {
        ctx.fetch = win.fetch.bind(win);
      }
    }
  } catch (error) {
    Zotero.debug(`[ZRCopilot] Could not copy Web globals: ${String(error)}`);
  }

  Services.scriptloader.loadSubScriptWithOptions(
    `${rootURI}content/scripts/__addonRef__.js`,
    { target: ctx, allowUnsafeURL: true },
  );
  await Zotero.__addonInstance__.hooks.onStartup();
}

async function onMainWindowLoad({ window }) {
  await Zotero.__addonInstance__?.hooks.onMainWindowLoad(window);
}

async function onMainWindowUnload({ window }) {
  await Zotero.__addonInstance__?.hooks.onMainWindowUnload(window);
}

async function shutdown(data, reason) {
  if (reason === APP_SHUTDOWN) {
    return;
  }

  await Zotero.__addonInstance__?.hooks.onShutdown();

  if (chromeHandle) {
    chromeHandle.destruct();
    chromeHandle = null;
  }
}

function uninstall() {}
