import Addon from "./addon";
import { config } from "../package.json";

// The bundle is evaluated once per Zotero session inside the plugin sandbox.
// Guard against double registration (e.g. while a dev reload is in flight).
if (!(Zotero as any)[config.addonInstance]) {
  const addon = new Addon();
  // `_globalThis` is the sandbox global created by addon/bootstrap.js.
  _globalThis.addon = addon;
  (Zotero as any)[config.addonInstance] = addon;
}
