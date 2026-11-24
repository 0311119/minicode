// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { showPrompt } from "./DialogService";

afterEach(cleanup);

it("distinguishes an empty Rename submission from Cancel when the source dialog permits empty input", async () => {
  let result!: Promise<string | null>;
  await act(async () => { result = showPrompt({ title: "Rename chat", message: "Name", defaultValue: "Old name", confirmLabel: "Save", allowEmpty: true }); });
  expect(screen.getByRole("dialog", { name: "Rename chat" }).getAttribute("data-wide")).toBe("true");
  expect(screen.getByRole("button", { name: "取消" }).getAttribute("data-variant")).toBe("ghost");
  const save = screen.getByRole("button", { name: "Save" });
  expect(save.getAttribute("data-variant")).toBe("primary");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "" } });
  fireEvent.click(save);
  expect(await result).toBe("");
});

it("keeps the existing empty-value behavior for unrelated prompts", async () => {
  let result!: Promise<string | null>;
  await act(async () => { result = showPrompt({ title: "Name", message: "Name", confirmLabel: "Save" }); });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await result).toBeNull();
});
