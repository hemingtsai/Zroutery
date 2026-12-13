import { define_plugin } from "zroutery:plugin/v1";

// Only non-secret settings enter this facet. All history handling is Rust-owned.
const presets = {
  "20-100": { enabled: true, user_ceiling: 20, model_item_budget: 100 },
  "100-100": { enabled: true, user_ceiling: 100, model_item_budget: 100 },
  "20-20": { enabled: true, user_ceiling: 20, model_item_budget: 20 },
  off: { enabled: false, user_ceiling: 20, model_item_budget: 100 },
};

export default define_plugin({
  validate_options: () => ({ errors: [] }),
  migrate_options: () => { throw new Error("unsupported_schema_version"); },
  ui_render: {
    settings: () => ({ kind: "stack", children: [
      { kind: "notice", tone: "warning", text: "Explicit installation-wide policy shared by its provider instances, not an official Xingchi limit. Default: 20 user / 100 model items. Original JSON history stays in the request; tokens are not reduced. Settings apply to the next provider snapshot (reload the gateway configuration)." },
      ...Object.keys(presets).map(key => ({ kind: "button", label: key === "off" ? "Disable history rewriting" : `Use ${key.replace("-", " user / ")} model items`, action_id: `history-${key}` })),
    ] }),
  },
  ui_action: {
    settings: input => {
      const policy = presets[input.action_id.replace(/^history-/, "")];
      if (!policy) return { kind: "none" };
      return { kind: "options_proposal", expected_revision: input.view_revision, options: { responses_history: policy } };
    },
  },
});
