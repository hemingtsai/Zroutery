// Optional OpenCode host adapter; this is not a Zroutery .zrp plugin entry.
// Options.sessions still explicitly selects sessions before HTTP/WS can block.
// Optional options.packing is disabled unless exact scope and both budgets exist.
// Packing rewrites a safe HTTP wire copy; it never edits stored session history.
import { Plugin } from "@opencode/plugin";
import { setup } from "./pack.mjs";

export default Plugin.define({ id: "zroutery.xingchi-guard", setup });
