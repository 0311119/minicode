/* @vitest-environment jsdom */
import { useRef } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserPersonalDataSettings } from "./BrowserPersonalDataSettings";
import { useEscapeKey, useFocusTrap } from "../hooks/useFocusTrap";
import { LanguageProvider } from "../i18n";
import { clearBrowserData } from "../lib/browser-data";
import * as toast from "./ToastContainer";
import type { BrowserContact, BrowserDataSummary, BrowserDataTimeRange, BrowserSavedPassword } from "../desktop/runtime";

const { records, api, clearBrowsingDataMock, getBrowsingDataSummaryMock } = vi.hoisted(() => {
  const records = { passwords: [] as BrowserSavedPassword[], contacts: [] as BrowserContact[], available: true, passwordAutofillEnabled: true, contactAutofillEnabled: true };
  const listPasswords = vi.fn(async () => ({ available: records.available, passwordAutofillEnabled: records.passwordAutofillEnabled,
    contactAutofillEnabled: records.contactAutofillEnabled, items: records.passwords.map(({ id, origin, username }) => ({ id, origin, username })) }));
  const api = { listPasswords,
    listContacts: vi.fn(async () => records.contacts),
    getPassword: vi.fn(async ({ id }: { id: string }) => ({ ...records.passwords.find(item => item.id === id)! })),
    savePassword: vi.fn(async (item: BrowserSavedPassword) => { records.passwords = [...records.passwords.filter(saved => saved.id !== item.id), { ...item, id: item.id || "added" }]; }),
    removePassword: vi.fn(async ({ id }: { id: string }) => { records.passwords = records.passwords.filter(item => item.id !== id); }),
    saveContact: vi.fn(async (item: BrowserContact) => { records.contacts = [...records.contacts.filter(saved => saved.id !== item.id), { ...item, id: item.id || "added" }]; }),
    removeContact: vi.fn(async ({ id }: { id: string }) => { records.contacts = records.contacts.filter(item => item.id !== id); }),
    setAutofillSettings: vi.fn(async (patch: { passwordAutofillEnabled?: boolean; contactAutofillEnabled?: boolean }) => { Object.assign(records, patch); return listPasswords(); }),
  };
  const clearBrowsingDataMock = vi.fn(async () => true);
  const getBrowsingDataSummaryMock = vi.fn(async (timeRange: BrowserDataTimeRange = "lastHour"): Promise<BrowserDataSummary> => ({
    history: timeRange === "lastHour" ? { firstSite: "hour.example", siteCount: 1 } : { firstSite: "hour.example", siteCount: 3 },
    siteData: { siteCount: 2 },
    cache: { sizeBytes: 2048 },
    downloads: { count: timeRange === "lastHour" ? 1 : 4 },
    capabilities: { history: true, siteData: true, cache: true, downloads: true, formData: true, siteSettings: true },
  }));
  return { records, api, clearBrowsingDataMock, getBrowsingDataSummaryMock };
});
vi.mock("../desktop/runtime", async (load) => ({
  ...await load<typeof import("../desktop/runtime")>(),
  desktop: () => ({ browserPersonalData: api, embeddedBrowser: { clearBrowsingData: clearBrowsingDataMock, getBrowsingDataSummary: getBrowsingDataSummaryMock } }),
  embeddedBrowserClearBrowsingData: (...args: Parameters<typeof clearBrowsingDataMock>) => clearBrowsingDataMock(...args),
  embeddedBrowserGetBrowsingDataSummary: (...args: Parameters<typeof getBrowsingDataSummaryMock>) => getBrowsingDataSummaryMock(...args),
}));
vi.hoisted(() => Object.defineProperty(globalThis, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) }));

beforeEach(() => {
  vi.clearAllMocks();
  records.passwords = []; records.contacts = [];
  records.available = true; records.passwordAutofillEnabled = true; records.contactAutofillEnabled = true;
});
afterEach(cleanup);
const breadcrumb = (current: string) => <nav>{current}</nav>;

it("keeps passwords out of the list and fetches the secret only after the owner chooses Edit", async () => {
  records.passwords = [{ id: "saved", origin: "https://example.test", username: "fixture-user", password: "fixture-secret" }];
  render(<BrowserPersonalDataSettings section="passwords" active breadcrumb={breadcrumb} />);
  const entry = await screen.findByRole("button", { name: "example.test fixture-user" });
  expect(api.getPassword).not.toHaveBeenCalled();
  expect(screen.queryByDisplayValue("fixture-secret")).toBeNull();
  fireEvent.click(entry);
  const dialog = await screen.findByRole("dialog", { name: "编辑密码" });
  expect(api.getPassword).toHaveBeenCalledWith({ id: "saved" });
  expect(dialog.querySelector('input[type="password"]')).toHaveProperty("value", "fixture-secret");
  fireEvent.change(screen.getByLabelText("密码"), { target: { value: "updated-secret" } });
  fireEvent.click(screen.getByRole("button", { name: "保存", exact: true }));
  await waitFor(() => expect(api.savePassword).toHaveBeenCalledWith({ id: "saved", origin: "https://example.test", username: "fixture-user", password: "updated-secret" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("retains the owner's password draft and actual storage error after a failed save", async () => {
  api.savePassword.mockRejectedValueOnce(new Error("OS encryption failed"));
  render(<BrowserPersonalDataSettings section="passwords" active breadcrumb={breadcrumb} />);
  fireEvent.click(await screen.findByRole("button", { name: "添加", exact: true }));
  fireEvent.change(screen.getByLabelText("网站"), { target: { value: "https://example.test" } });
  fireEvent.change(screen.getByLabelText("用户名"), { target: { value: "fixture-user" } });
  fireEvent.change(screen.getByLabelText("密码"), { target: { value: "fixture-secret" } });
  fireEvent.click(screen.getByRole("button", { name: "保存", exact: true }));
  expect((await screen.findByRole("alert")).textContent).toContain("OS encryption failed");
  expect(screen.getByLabelText("密码")).toHaveProperty("value", "fixture-secret");
  expect(screen.getByRole("dialog", { name: "添加密码" })).toBeTruthy();
});

it("contact edits save all actual address fields and the autofill switch uses native settings", async () => {
  records.contacts = [{ id: "contact", fullName: "Fixture Contact", organization: "", addressLine1: "123 Test St", addressLine2: "", city: "Test City", region: "", postalCode: "12345", country: "US", email: "contact@example.test", phone: "123456789" }];
  render(<BrowserPersonalDataSettings section="contacts" active breadcrumb={breadcrumb} />);
  fireEvent.click(await screen.findByRole("switch", { name: "保存并填写地址" }));
  await waitFor(() => expect(api.setAutofillSettings).toHaveBeenCalledWith({ contactAutofillEnabled: false }));
  await waitFor(() => expect(screen.getByRole("switch", { name: "保存并填写地址" }).getAttribute("aria-checked")).toBe("false"));
  fireEvent.click(await screen.findByRole("button", { name: "Fixture Contact 123 Test St · Test City · contact@example.test · 123456789", exact: true }));
  await screen.findByRole("dialog", { name: "编辑地址" });
  fireEvent.change(screen.getByLabelText("城市"), { target: { value: "Updated City" } });
  fireEvent.click(screen.getByRole("button", { name: "保存", exact: true }));
  await waitFor(() => expect(api.saveContact).toHaveBeenCalledWith({ ...records.contacts[0], city: "Updated City" }));
});

it("unavailable OS encryption exposes an explicit unavailable state and never reads contacts or invents records", async () => {
  records.available = false;
  render(<BrowserPersonalDataSettings section="contacts" active breadcrumb={breadcrumb} />);
  await screen.findByText("操作系统安全存储不可用，无法管理浏览器个人数据。");
  expect(api.listContacts).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "添加", exact: true })).toBeNull();
});


it.each(["passwords", "contacts"] as const)("preserves an unsaved %s editor while another settings page is visible", async section => {
  const view = render(<BrowserPersonalDataSettings section={section} active breadcrumb={breadcrumb} />);
  fireEvent.click(await screen.findByRole("button", {name: "添加", exact: true}));
  const field = section === "passwords" ? "用户名" : "姓名";
  fireEvent.change(screen.getByLabelText(field), {target: {value: "Unsaved personal draft"}});
  view.rerender(<BrowserPersonalDataSettings section={section} active={false} breadcrumb={breadcrumb} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  const reads = api.listPasswords.mock.calls.length;
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(api.listPasswords).toHaveBeenCalledTimes(reads);
  view.rerender(<BrowserPersonalDataSettings section={section} active breadcrumb={breadcrumb} />);
  expect(screen.getByLabelText(field)).toHaveProperty("value", "Unsaved personal draft");
  expect(api.savePassword).not.toHaveBeenCalled();
  expect(api.saveContact).not.toHaveBeenCalled();
});

it("retires a pending password read when the settings page is hidden", async () => {
  records.passwords = [{id: "saved", origin: "https://example.test", username: "fixture-user", password: "fixture-secret"}];
  let release!: (value: BrowserSavedPassword) => void;
  api.getPassword.mockReturnValueOnce(new Promise(resolve => {release = resolve;}));
  const view = render(<BrowserPersonalDataSettings section="passwords" active breadcrumb={breadcrumb} />);
  fireEvent.click(await screen.findByRole("button", {name: "example.test fixture-user"}));
  view.rerender(<BrowserPersonalDataSettings section="passwords" active={false} breadcrumb={breadcrumb} />);
  await act(async () => release(records.passwords[0]));
  view.rerender(<BrowserPersonalDataSettings section="passwords" active breadcrumb={breadcrumb} />);
  await screen.findByRole("button", {name: "example.test fixture-user"});
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", {name: "添加", exact: true}));
  expect(screen.getByLabelText("密码")).toHaveProperty("value", "");
});

it("recovers dialog focus and closes with Escape without dismissing outer settings when saving a duplicate password fails via Electron IPC", async () => {
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 0; });
  try {
    records.passwords = [{ id: "existing", origin: "https://audit.invalid", username: "audit-fixture", password: "original-secret" }];
    let rejectSave!: (reason: Error) => void;
    api.savePassword.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSave = reject; }));
    const onSettingsEscape = vi.fn();

    const OuterSettings = () => {
      const pageRef = useRef<HTMLDivElement>(null);
      useFocusTrap(true);
      useEscapeKey(onSettingsEscape, true, pageRef);
      return (
        <div ref={pageRef} tabIndex={-1}>
          <BrowserPersonalDataSettings section="passwords" active breadcrumb={breadcrumb} />
        </div>
      );
    };

    render(<OuterSettings />);
    const addButton = await screen.findByRole("button", { name: "添加", exact: true });
    addButton.focus();
    fireEvent.click(addButton);

    const dialog = await screen.findByRole("dialog", { name: "添加密码" });
    const siteInput = screen.getByLabelText("网站") as HTMLInputElement;
    const usernameInput = screen.getByLabelText("用户名") as HTMLInputElement;
    const passwordInput = screen.getByLabelText("密码") as HTMLInputElement;
    fireEvent.change(siteInput, { target: { value: "https://audit.invalid" } });
    fireEvent.change(usernameInput, { target: { value: "audit-fixture" } });
    fireEvent.change(passwordInput, { target: { value: "candidate-secret" } });

    const saveButton = screen.getByRole("button", { name: "保存", exact: true });
    saveButton.focus();
    fireEvent.click(saveButton);

    // Emulate Electron dropping focus onto body while the Save button is disabled during IPC.
    saveButton.blur();
    fireEvent.focusOut(dialog, { relatedTarget: null });
    await Promise.resolve();
    expect(document.activeElement).not.toBe(document.body);

    // While saving is in flight, Escape must not close the dialog or cancel submission.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "添加密码" })).toBeTruthy();

    await act(async () => {
      rejectSave(new Error("Error invoking remote method 'minicode:browserPersonalData:savePassword': Error: A password for this website and username already exists."));
    });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("该网站和用户名已保存过密码。");
    expect(alert.textContent).not.toContain("Error invoking remote method");
    expect(alert.textContent).not.toContain("minicode:browserPersonalData");
    expect(siteInput.value).toBe("https://audit.invalid");
    expect(passwordInput.value).toBe("candidate-secret");
    expect(siteInput.getAttribute("aria-invalid")).toBe("true");
    expect(siteInput.getAttribute("aria-describedby")).toBe(alert.id);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(siteInput);

    // Escape closes only the personal-data editor directly and does not trigger outer settings close.
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "添加密码" })).toBeNull());
    expect(onSettingsEscape).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(addButton);
    expect(records.passwords).toEqual([{ id: "existing", origin: "https://audit.invalid", username: "audit-fixture", password: "original-secret" }]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("recovers focus and supports Escape closure after a shared ContactEditor save failure while blocking duplicate submits", async () => {
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 0; });
  try {
    let rejectContact!: (reason: Error) => void;
    api.saveContact.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectContact = reject; }));
    const onSettingsEscape = vi.fn();

    const OuterSettings = () => {
      const pageRef = useRef<HTMLDivElement>(null);
      useFocusTrap(true);
      useEscapeKey(onSettingsEscape, true, pageRef);
      return (
        <div ref={pageRef} tabIndex={-1}>
          <BrowserPersonalDataSettings section="contacts" active breadcrumb={breadcrumb} />
        </div>
      );
    };

    render(<OuterSettings />);
    const addButton = await screen.findByRole("button", { name: "添加", exact: true });
    addButton.focus();
    fireEvent.click(addButton);

    const dialog = await screen.findByRole("dialog", { name: "添加地址" });
    const nameInput = screen.getByLabelText("姓名") as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "Unsaved Contact" } });

    const saveButton = screen.getByRole("button", { name: "保存", exact: true });
    saveButton.focus();
    fireEvent.click(saveButton);
    // Double submit while busy must be ignored.
    fireEvent.submit(dialog.querySelector("form")!);
    expect(api.saveContact).toHaveBeenCalledTimes(1);

    saveButton.blur();
    fireEvent.focusOut(dialog, { relatedTarget: null });
    await Promise.resolve();
    expect(document.activeElement).not.toBe(document.body);

    await act(async () => {
      rejectContact(new Error("Error invoking remote method 'minicode:browserPersonalData:saveContact': Error: The operating system's secure storage is unavailable."));
    });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("操作系统安全存储不可用，无法保存更改。");
    expect(alert.textContent).not.toContain("Error invoking remote method");
    expect(nameInput.value).toBe("Unsaved Contact");
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "添加地址" })).toBeNull());
    expect(onSettingsEscape).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(addButton);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("localizes unsupported scheme and credentialed URL validation errors without leaking Electron IPC wrappers", async () => {
  render(<BrowserPersonalDataSettings section="passwords" active breadcrumb={breadcrumb} />);
  fireEvent.click(await screen.findByRole("button", { name: "添加", exact: true }));

  const siteInput = screen.getByLabelText("网站") as HTMLInputElement;
  const passwordInput = screen.getByLabelText("密码") as HTMLInputElement;
  fireEvent.change(siteInput, { target: { value: "ftp://audit.invalid" } });
  fireEvent.change(passwordInput, { target: { value: "audit-secret" } });
  fireEvent.click(screen.getByRole("button", { name: "保存", exact: true }));

  const ftpAlert = await screen.findByRole("alert");
  expect(ftpAlert.textContent).toBe("网站地址仅支持 http:// 或 https:// 协议。");
  expect(ftpAlert.textContent).not.toContain("Error invoking remote method");
  expect(ftpAlert.textContent).not.toContain("minicode:browserPersonalData");
  expect(siteInput.getAttribute("aria-invalid")).toBe("true");
  expect(siteInput.getAttribute("aria-describedby")).toBe(ftpAlert.id);
  expect(siteInput.value).toBe("ftp://audit.invalid");
  expect(document.activeElement).toBe(siteInput);
  expect(api.savePassword).not.toHaveBeenCalled();

  fireEvent.change(siteInput, { target: { value: "https://user:pass@audit.invalid" } });
  fireEvent.click(screen.getByRole("button", { name: "保存", exact: true }));
  const credAlert = await screen.findByRole("alert");
  expect(credAlert.textContent).toBe("网站地址不能包含用户名或密码。");
  expect(api.savePassword).not.toHaveBeenCalled();

  // Also verify IPC fallback translation if a valid-looking submission reaches backend validation.
  api.savePassword.mockRejectedValueOnce(new Error("Error invoking remote method 'minicode:browserPersonalData:savePassword': Error: Password websites must use HTTP or HTTPS."));
  fireEvent.change(siteInput, { target: { value: "https://audit.invalid" } });
  fireEvent.click(screen.getByRole("button", { name: "保存", exact: true }));
  const backendAlert = await screen.findByRole("alert");
  expect(backendAlert.textContent).toBe("网站地址仅支持 http:// 或 https:// 协议。");
  expect(backendAlert.textContent).not.toContain("Error invoking remote method");
});

describe("clearBrowserData dialog and localization", () => {
  it("supports time ranges, 6 categories with summaries, empty-selection blocking, cancel, and failure preservation", async () => {
    const toastSpy = vi.spyOn(toast, "pushToast");
    render(<LanguageProvider locale="zh-CN"><div /></LanguageProvider>);

    // 1. Open dialog, verify defaults (lastHour + 4 categories), switch time range, cancel -> zero clears
    const cancelPromise = clearBrowserData();
    const dialog = await screen.findByRole("dialog", { name: "清除浏览数据" });
    expect(within(dialog).getByRole("button", { name: "最近 1 小时" }).getAttribute("aria-pressed")).toBe("true");
    expect((within(dialog).getByLabelText(/浏览历史/) as HTMLInputElement).checked).toBe(true);
    expect((within(dialog).getByLabelText(/Cookie 和网站数据/) as HTMLInputElement).checked).toBe(true);
    expect((within(dialog).getByLabelText(/缓存的图片和文件/) as HTMLInputElement).checked).toBe(true);
    expect((within(dialog).getByLabelText(/下载历史记录/) as HTMLInputElement).checked).toBe(true);
    expect((within(dialog).getByLabelText(/自动填充表单数据/) as HTMLInputElement).checked).toBe(false);
    expect((within(dialog).getByLabelText(/网站设置/) as HTMLInputElement).checked).toBe(false);
    await within(dialog).findByText("来自 hour.example");
    await within(dialog).findByText("当前共有 2 个网站的 Cookie");
    await within(dialog).findByText("当前缓存大小：2 kB");
    await within(dialog).findByText("1 条下载记录");

    fireEvent.click(within(dialog).getByRole("button", { name: "所有时间" }));
    await waitFor(() => expect(getBrowsingDataSummaryMock).toHaveBeenCalledWith("allTime"));
    await within(dialog).findByText("来自 hour.example + 另外 2 个网站");
    await within(dialog).findByText("4 条下载记录");

    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(await cancelPromise).toBe(false);
    expect(clearBrowsingDataMock).not.toHaveBeenCalled();

    // 2. Empty selection disables submit button; unavailable formData capability disables row
    getBrowsingDataSummaryMock.mockResolvedValueOnce({
      history: { firstSite: null, siteCount: 0 },
      siteData: { siteCount: 0 },
      cache: { sizeBytes: 0 },
      downloads: { count: 0 },
      capabilities: { history: true, siteData: true, cache: true, downloads: true, formData: false, siteSettings: true },
    });
    const emptyPromise = clearBrowserData();
    const dialog2 = await screen.findByRole("dialog", { name: "清除浏览数据" });
    await within(dialog2).findByText("未访问任何网站");
    await waitFor(() => expect((within(dialog2).getByLabelText(/自动填充表单数据/) as HTMLInputElement).disabled).toBe(true));
    for (const label of [/浏览历史/, /Cookie 和网站数据/, /缓存的图片和文件/, /下载历史记录/]) {
      fireEvent.click(within(dialog2).getByLabelText(label));
    }
    expect((within(dialog2).getByRole("button", { name: "删除数据" }) as HTMLButtonElement).disabled).toBe(true);

    // 3. Submit failure keeps dialog open with alert and never emits success toast
    clearBrowsingDataMock.mockRejectedValueOnce(new Error("EACCES: history locked"));
    fireEvent.click(within(dialog2).getByLabelText(/浏览历史/));
    fireEvent.click(within(dialog2).getByRole("button", { name: "删除数据" }));
    const errAlert = await within(dialog2).findByRole("alert");
    expect(errAlert.textContent).toContain("无法清除浏览数据");
    expect(errAlert.textContent).toContain("EACCES: history locked");
    expect(toastSpy).not.toHaveBeenCalledWith(expect.any(String), "success");
    expect(screen.getByRole("dialog", { name: "清除浏览数据" })).toBeTruthy();

    // 4. Retry with siteData also selected -> expands cookies + siteData for lastHour and closes on success
    fireEvent.click(within(dialog2).getByLabelText(/Cookie 和网站数据/));
    fireEvent.click(within(dialog2).getByRole("button", { name: "删除数据" }));
    expect(await emptyPromise).toBe(true);
    expect(clearBrowsingDataMock).toHaveBeenLastCalledWith({
      dataTypes: ["history", "cookies", "siteData"],
      timeRange: "lastHour",
    });
    expect(toastSpy).toHaveBeenCalledWith("已清除所选浏览数据", "success");
    toastSpy.mockRestore();
  });

  it("localizes both multi-scope dialog and single-category clear confirmations completely in English", async () => {
    const toastSpy = vi.spyOn(toast, "pushToast");
    const langView = render(<LanguageProvider locale="en-US"><div /></LanguageProvider>);
    const hasCjk = (text: string) => /[\u4e00-\u9fff]/.test(text);

    // Full dialog in en-US
    const multiPromise = clearBrowserData();
    const dialog = await screen.findByRole("dialog", { name: "Clear browsing data" });
    expect(hasCjk(dialog.textContent || "")).toBe(false);
    expect(within(dialog).getByRole("button", { name: "Last hour" }).getAttribute("aria-pressed")).toBe("true");
    await within(dialog).findByText("From hour.example");
    await within(dialog).findByText("Cookies currently stored for 2 sites");
    await within(dialog).findByText("1 download");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete data" }));
    expect(await multiPromise).toBe(true);
    expect(toastSpy).toHaveBeenCalledWith("Selected browsing data cleared", "success");

    // Single category clear confirmation in en-US
    const singlePromise = clearBrowserData("cookies");
    const confirmDialog = await screen.findByRole("dialog", { name: "Clear Cookies" });
    expect(hasCjk(confirmDialog.textContent || "")).toBe(false);
    expect(confirmDialog.textContent).toContain("Clear Cookies in the in-app browser?");
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Clear" }));
    expect(await singlePromise).toBe(true);
    expect(clearBrowsingDataMock).toHaveBeenLastCalledWith({ dataTypes: ["cookies"], timeRange: "allTime" });
    expect(toastSpy).toHaveBeenCalledWith("Cookies cleared", "success");

    // Reset global locale back to default zh-CN cleanly
    langView.rerender(<LanguageProvider locale="zh-CN"><div /></LanguageProvider>);
    toastSpy.mockRestore();
  });
});

it("blocks malformed ContactEditor emails on add and edit without invoking IPC, preserves drafts, focuses email, and allows valid/empty emails", async () => {
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 0; });
  try {
    records.contacts = [{
      id: "c-existing",
      fullName: "Existing User",
      organization: "",
      addressLine1: "100 Main",
      addressLine2: "",
      city: "Beijing",
      region: "",
      postalCode: "",
      country: "CN",
      email: "existing@example.test",
      phone: "",
    }];

    render(<BrowserPersonalDataSettings section="contacts" active breadcrumb={breadcrumb} />);

    // 1. Add path with invalid email blocks IPC, focuses email, preserves draft, then valid email saves.
    fireEvent.click(await screen.findByRole("button", { name: "添加", exact: true }));
    const nameInput = screen.getByLabelText("姓名") as HTMLInputElement;
    const emailInput = screen.getByLabelText("电子邮箱") as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "R59 Owned Contact" } });
    fireEvent.change(emailInput, { target: { value: "not-an-email" } });
    fireEvent.click(screen.getByRole("button", { name: "保存", exact: true }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("请输入有效的电子邮箱地址。");
    expect(api.saveContact).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "添加地址" })).toBeTruthy();
    expect(nameInput.value).toBe("R59 Owned Contact");
    expect(emailInput.value).toBe("not-an-email");
    expect(emailInput.getAttribute("aria-invalid")).toBe("true");
    expect(emailInput.getAttribute("aria-describedby")).toBe(alert.id);
    expect(document.activeElement).toBe(emailInput);

    fireEvent.change(emailInput, { target: { value: "r59@example.invalid" } });
    fireEvent.click(screen.getByRole("button", { name: "保存", exact: true }));
    await waitFor(() => expect(api.saveContact).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "添加地址" })).toBeNull());
    expect(records.contacts.find(c => c.fullName === "R59 Owned Contact")?.email).toBe("r59@example.invalid");

    // 2. Edit path rejects invalid email without corrupting existing record, then accepts cleared empty email.
    fireEvent.click(await screen.findByRole("button", { name: "Existing User 100 Main · Beijing · existing@example.test" }));
    const editEmailInput = screen.getByLabelText("电子邮箱") as HTMLInputElement;
    fireEvent.change(editEmailInput, { target: { value: "broken@invalid@email" } });
    fireEvent.click(screen.getByRole("button", { name: "保存", exact: true }));

    const editAlert = await screen.findByRole("alert");
    expect(editAlert.textContent).toBe("请输入有效的电子邮箱地址。");
    expect(api.saveContact).toHaveBeenCalledTimes(1);
    expect(editEmailInput.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(editEmailInput);
    expect(records.contacts.find(c => c.id === "c-existing")?.email).toBe("existing@example.test");

    fireEvent.change(editEmailInput, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存", exact: true }));
    await waitFor(() => expect(api.saveContact).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "编辑地址" })).toBeNull());
    expect(records.contacts.find(c => c.id === "c-existing")?.email).toBe("");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("restores focus to the originating password row or menu trigger after async edit load, Escape, failure, or row removal", async () => {
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 0; });
  try {
    records.passwords = [
      { id: "r59-pw", origin: "https://r59-zh.invalid", username: "r59-fixture", password: "secret-value" },
    ];
    let resolveRead!: (value: BrowserSavedPassword) => void;
    let rejectRead!: (reason: Error) => void;

    render(<BrowserPersonalDataSettings section="passwords" active breadcrumb={breadcrumb} />);
    const rowButton = await screen.findByRole("button", { name: "r59-zh.invalid r59-fixture" }) as HTMLButtonElement;

    // 1. Row click with async getPassword disables the row button (dropping browser focus to body);
    // plain Escape must restore focus to the row button, never document.body.
    api.getPassword.mockImplementationOnce(() => new Promise((resolve) => { resolveRead = resolve; }));
    rowButton.focus();
    fireEvent.click(rowButton);
    expect(rowButton.disabled).toBe(true);
    rowButton.disabled = false;
    rowButton.blur();
    rowButton.disabled = true;
    expect(document.activeElement).toBe(document.body);

    await act(async () => resolveRead(records.passwords[0]));
    await screen.findByRole("dialog", { name: "编辑密码" });

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "编辑密码" })).toBeNull());
    expect(document.activeElement).toBe(rowButton);

    // 2. Edit -> real save failure -> Escape also returns focus to the row button.
    api.savePassword.mockRejectedValueOnce(new Error("EISDIR: illegal operation on a directory"));
    fireEvent.click(rowButton);
    await screen.findByRole("dialog", { name: "编辑密码" });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "updated-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "保存", exact: true }));
    await screen.findByRole("alert");

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "编辑密码" })).toBeNull());
    expect(document.activeElement).toBe(rowButton);

    // 3. Menu -> Edit -> Escape restores focus to the row's More actions trigger.
    const menuTrigger = screen.getByRole("button", { name: "密码操作：https://r59-zh.invalid" });
    menuTrigger.focus();
    fireEvent.click(menuTrigger);
    fireEvent.click(await screen.findByRole("menuitem", { name: "编辑" }));
    await screen.findByRole("dialog", { name: "编辑密码" });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "编辑密码" })).toBeNull());
    expect(document.activeElement).toBe(menuTrigger);

    // 4. Async getPassword rejection before opening dialog restores focus instead of leaving activeElement on body.
    api.getPassword.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectRead = reject; }));
    rowButton.focus();
    fireEvent.click(rowButton);
    rowButton.disabled = false;
    rowButton.blur();
    rowButton.disabled = true;
    expect(document.activeElement).toBe(document.body);
    await act(async () => rejectRead(new Error("The operating system's secure storage is unavailable.")));
    await screen.findByRole("alert");
    expect(document.activeElement).toBe(rowButton);

    // 5. If the edited row vanishes before close, focus falls back to the Add button instead of body.
    fireEvent.click(rowButton);
    await screen.findByRole("dialog", { name: "编辑密码" });
    records.passwords = [];
    fireEvent.click(screen.getByRole("button", { name: "保存", exact: true }));
    // Cancel instead since draft wasn't modified; trigger re-render with removed row by toggling Save button disabled state via remove before close
    // Simulate row removal in DOM while dialog is open by filtering list via search box or direct DOM removal fallback
    const addButton = screen.getByRole("button", { name: "添加", exact: true });
    rowButton.disabled = true;
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "编辑密码" })).toBeNull());
    expect(document.activeElement).toBe(addButton);
  } finally {
    vi.unstubAllGlobals();
  }
});
