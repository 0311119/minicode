import { describe, expect, it } from "vitest";
import { SETTINGS_OPTIONS, rankSettingsSearchResults, type SearchableSettingsOption, type SettingsSearchPanel } from "./settingsSearch";

const catalog = SETTINGS_OPTIONS.map(option => ({ ...option, sourceTitle: option.title }));
const panels: SettingsSearchPanel[] = [
  { tab: "general", label: "常规" }, { tab: "appearance", label: "外观" },
  { tab: "provider", label: "模型与 API" }, { tab: "plugins", label: "插件" },
  { tab: "skills", label: "技能" }, { tab: "connectors", label: "MCP" },
  { tab: "marketplace", label: "插件市场" }, { tab: "advanced", label: "环境" },
  { tab: "worktrees", label: "Worktrees" },
];
const option = (tab: SearchableSettingsOption["tab"], title: string, description = "", keywords = ""): SearchableSettingsOption => ({ tab, title, sourceTitle: title, description, keywords });

describe("Native Settings search destinations", () => {
  it("returns the page label before its individual matches", () => {
    expect(rankSettingsSearchResults(panels, catalog, " 外观 ")).toEqual([
      { tab: "appearance", panelTab: "appearance", panelLabel: "外观", label: "外观", target: null },
    ]);
  });

  it("deduplicates a broad font search while preserving precise advanced-control destinations", () => {
    const broad = rankSettingsSearchResults(panels, catalog, "字号");
    expect(broad).toHaveLength(1);
    expect(broad[0]).toMatchObject({ tab: "appearance", target: { sourceTitle: "界面字号" } });
    expect(rankSettingsSearchResults(panels, catalog, "代码字体大小")).toEqual([
      { tab: "appearance", panelTab: "appearance", panelLabel: "外观", label: "代码字体大小", target: { title: "代码字体大小", sourceTitle: "代码字体大小" } },
    ]);
  });

  it("matches all message tokens within one actual option group", () => {
    const groups = [option("general", "Alpha", "Beta"), option("general", "Gamma", "Delta")];
    const matched = rankSettingsSearchResults([{ tab: "general", label: "General" }], groups, "alpha beta");
    expect(matched).toHaveLength(1);
    expect(matched[0].target?.sourceTitle).toBe("Alpha");
    expect(rankSettingsSearchResults([{ tab: "general", label: "General" }], groups, "alpha delta")).toEqual([]);
  });

  it("keeps message-text substring gating while section labels can match camel initials", () => {
    expect(rankSettingsSearchResults([{ tab: "general", label: "General" }], [option("general", "FooBar")], "FB")).toEqual([]);
    expect(rankSettingsSearchResults([{ tab: "general", label: "FooBar" }], [], "FB")).toMatchObject([{ label: "FooBar", target: null }]);
  });

  it("sorts equal labels by native term priority before original section order", () => {
    const ordered: SettingsSearchPanel[] = [{ tab: "appearance", label: "Appearance" }, { tab: "general", label: "General" }];
    const entries = [option("appearance", "needle"), option("general", "Control", "", "needle")];
    expect(rankSettingsSearchResults(ordered, entries, "needle").map(result => result.tab)).toEqual(["general", "appearance"]);
  });

  it("uses real section terms for page destinations without inventing an option anchor", () => {
    expect(rankSettingsSearchResults([{ tab: "general", label: "General", terms: ["permissions"] }], [], "permissions"))
      .toEqual([{ tab: "general", panelTab: "general", panelLabel: "General", label: "permissions", target: null }]);
  });

  it("deduplicates containing plugin pages after selecting the actual child destination", () => {
    const matched = rankSettingsSearchResults(panels, catalog, "MCP");
    expect(matched.filter(result => result.panelTab === "plugins")).toHaveLength(1);
    expect(matched.find(result => result.panelTab === "plugins")).toMatchObject({ tab: "connectors", panelLabel: "插件", label: "MCP" });
  });

  it("prioritizes the actual environment section and treats whitespace as inactive search", () => {
    const matched = rankSettingsSearchResults(panels, [option("general", "环"), option("advanced", "本地环境")], "环");
    expect(matched[0].tab).toBe("advanced");
    expect(rankSettingsSearchResults(panels, catalog, " \t\n ")).toEqual([]);
    expect(rankSettingsSearchResults(panels, catalog, "no-setting-matches-987654")).toEqual([]);
  });
});
