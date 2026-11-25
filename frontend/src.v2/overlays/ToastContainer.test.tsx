/* @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pushToast, ToastContainer } from "./ToastContainer";

describe("ToastContainer", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("exposes a named dismiss button", async () => {
    render(<ToastContainer />);
    act(() => pushToast("Saved", "success", 0));

    const toast = screen.getByRole("status");
    expect(toast.textContent).toContain("Saved");
    expect(toast.getAttribute("title")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "关闭通知" }));

    await waitFor(() => expect(screen.queryByText("Saved")).toBeNull());
  });

  it("keeps transient success feedback compact", () => {
    render(<ToastContainer />);
    act(() => pushToast("Saved", "success", 1200));

    expect(screen.getByRole("status").textContent).toContain("Saved");
    // Every toast is dismissible now, including transient success ones.
    expect(screen.queryByRole("button", { name: "关闭通知" })).not.toBeNull();
  });

  it("executes the explicit action and dismisses its notification", async () => {
    const onClick = vi.fn();
    render(<ToastContainer />);
    act(() => pushToast("Chat unarchived", "success", 0, { id: "unarchive-A", label: "View", onClick }));
    expect(onClick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    expect(onClick).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByText("Chat unarchived")).toBeNull());
  });

  it("keeps different owners' actions when their message text is identical", () => {
    const first = vi.fn(), second = vi.fn(), updated = vi.fn();
    render(<ToastContainer />);
    act(() => {
      pushToast("Chat unarchived", "success", 0, { id: "unarchive-A", label: "View", onClick: first });
      pushToast("Chat unarchived", "success", 0, { id: "unarchive-B", label: "View", onClick: second });
      pushToast("Chat unarchived", "success", 0, { id: "unarchive-B", label: "View", onClick: updated });
    });
    const actions = screen.getAllByRole("button", { name: "View" });
    expect(actions).toHaveLength(2);
    fireEvent.click(actions[0]);
    fireEvent.click(actions[1]);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    expect(updated).toHaveBeenCalledTimes(1);
  });

  it("deduplicates notifications and keeps only the newest three", () => {
    render(<ToastContainer />);
    act(() => {
      pushToast("First", "info", 0);
      pushToast("Second", "info", 0);
      pushToast("Third", "info", 0);
      pushToast("Fourth", "info", 0);
      pushToast("Fourth", "info", 0);
    });

    expect(screen.queryByText("First")).toBeNull();
    expect(screen.getByText("Second")).toBeTruthy();
    expect(screen.getByText("Third")).toBeTruthy();
    expect(screen.getAllByText("Fourth")).toHaveLength(1);
  });

  it("pauses finite-duration countdown while document is hidden and resumes with remaining time", () => {
    vi.useFakeTimers();
    let hidden = false;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    const onClick = vi.fn();

    render(<ToastContainer />);
    act(() => {
      pushToast("已恢复任务：审计对话", "success", undefined, { id: "unarchive-thread-audit", label: "查看", onClick });
    });

    act(() => vi.advanceTimersByTime(1000));
    act(() => {
      hidden = true;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(screen.getByRole("status").getAttribute("data-paused")).toBe("true");

    act(() => vi.advanceTimersByTime(1800));
    const status = screen.getByRole("status");
    expect(status.className).not.toContain("toast-exit");
    expect(screen.getByRole("button", { name: "查看" })).toBeTruthy();

    act(() => {
      hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(screen.getByRole("status").getAttribute("data-paused")).toBeNull();

    // Only the remaining 1600ms should run after becoming visible.
    act(() => vi.advanceTimersByTime(1599));
    expect(screen.getByRole("status").className).not.toContain("toast-exit");

    // Clicking the action after resume executes once and prevents double triggers during exit.
    const viewButton = screen.getByRole("button", { name: "查看" });
    fireEvent.click(viewButton);
    fireEvent.click(viewButton);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status").className).toContain("toast-exit");

    act(() => vi.advanceTimersByTime(200));
    expect(screen.queryByText("已恢复任务：审计对话")).toBeNull();
  });

  it("grants a toast created while document is hidden its full duration once visible", () => {
    vi.useFakeTimers();
    let hidden = true;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);

    render(<ToastContainer />);
    act(() => {
      pushToast("后台恢复通知", "success");
    });

    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByRole("status").className).not.toContain("toast-exit");

    act(() => {
      hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
    });

    act(() => vi.advanceTimersByTime(2599));
    expect(screen.getByRole("status").className).not.toContain("toast-exit");

    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByRole("status").className).toContain("toast-exit");

    act(() => vi.advanceTimersByTime(200));
    expect(screen.queryByText("后台恢复通知")).toBeNull();
  });

  it("does not double-subtract or extend duration when hover and hidden pauses overlap", () => {
    vi.useFakeTimers();
    let hidden = false;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);

    render(<ToastContainer />);
    act(() => {
      pushToast("重叠暂停测试", "info", 2000);
    });

    // Run 500ms visible -> 1500ms left.
    act(() => vi.advanceTimersByTime(500));
    const card = screen.getByRole("status");
    // Hover starts pause.
    fireEvent.mouseEnter(card);
    act(() => vi.advanceTimersByTime(1000));
    // Hidden overlaps while still hovered.
    act(() => {
      hidden = true;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    act(() => vi.advanceTimersByTime(1000));
    // Unhover while still hidden -> remains paused.
    fireEvent.mouseLeave(card);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByRole("status").className).not.toContain("toast-exit");

    // Unhide -> exactly 1500ms left.
    act(() => {
      hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    act(() => vi.advanceTimersByTime(1499));
    expect(screen.getByRole("status").className).not.toContain("toast-exit");
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByRole("status").className).toContain("toast-exit");
  });

  it("keeps persistent duration=0 toasts alive across visibility changes, allows manual dismiss while paused, and cleans listeners on unmount", () => {
    vi.useFakeTimers();
    let hidden = false;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    const removeSpy = vi.spyOn(document, "removeEventListener");

    const view = render(<ToastContainer />);
    act(() => {
      pushToast("持久通知", "info", 0);
      pushToast("可手动关闭", "success", 2600);
    });

    act(() => {
      hidden = true;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    act(() => vi.advanceTimersByTime(10000));
    expect(screen.getByText("持久通知")).toBeTruthy();

    const closeButtons = screen.getAllByRole("button", { name: "关闭通知" });
    fireEvent.click(closeButtons[1]);
    act(() => vi.advanceTimersByTime(200));
    expect(screen.queryByText("可手动关闭")).toBeNull();
    expect(screen.getByText("持久通知")).toBeTruthy();

    act(() => {
      hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    act(() => vi.advanceTimersByTime(10000));
    expect(screen.getByText("持久通知")).toBeTruthy();

    view.unmount();
    expect(removeSpy).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
  });
});
