import { describe, expect, it } from "vitest";
import { modelSelectionPatch, runtimeModelSelectionPatch } from "./model-selection";

describe("resolved model selection projection", () => {
  it("replaces a retained high selection with explicit off without reading raw or wire values", () => {
    const state = { effortLevel: "high" };
    const restored = { ...state, ...modelSelectionPatch({
      model: "declared-model", configured_reasoning_effort: "high",
      effective_reasoning_effort: "off", wire_reasoning_effort: "",
    }) };
    expect(restored.effortLevel).toBe("off");
  });

  it("restores explicit off from the owning conversation snapshot", () => {
    const restored = runtimeModelSelectionPatch({
      active_conversation_id: "owner", workspace_root: "/workspace",
      provider_capabilities: {
        model: "declared-model", effective_reasoning_effort: "off",
        configured_reasoning_effort: "off", wire_reasoning_effort: "",
      },
    }, {
      conversationId: "owner", workingDirectory: "/workspace", runtimeCapabilities: {},
    });
    expect(restored.effortLevel).toBe("off");
    expect(restored.runtimeCapabilities?.provider_capabilities?.wire_reasoning_effort).toBe("");
  });

  it("keeps an unvalidated raw effort out of the selected state", () => {
    const patch = modelSelectionPatch({
      configured_reasoning_effort: "none", effective_reasoning_effort: "",
      wire_reasoning_effort: "",
    });
    expect(patch).not.toHaveProperty("effortLevel");
  });
});
