import { expect, type ElectronApplication } from "@playwright/test";

/** Stub the OS selection only; production IPC still owns and reads each file. */
export async function selectNativeFiles(app: ElectronApplication, filePaths: string[], activate: () => Promise<unknown>) {
  await app.evaluate(({ dialog }, selected) => {
    const original = dialog.showOpenDialog;
    const picker = { original, receipt: null as null | { ownerId: number; title: string; properties: string[] } };
    (globalThis as any).__minicodeTestFilePicker = picker;
    dialog.showOpenDialog = async (...args: any[]) => {
      dialog.showOpenDialog = original;
      const [owner, options] = args;
      picker.receipt = { ownerId: owner.id, title: options.title, properties: options.properties };
      return { canceled: false, filePaths: selected };
    };
  }, filePaths);
  try {
    await activate();
    await expect.poll(() => app.evaluate(() => (globalThis as any).__minicodeTestFilePicker.receipt), { timeout: 30_000 })
      .toMatchObject({ title: "文件和文件夹", properties: ["openFile", ...(process.platform === "darwin" ? ["openDirectory"] : []), "multiSelections"] });
    expect(await app.evaluate(() => (globalThis as any).__minicodeTestFilePicker.receipt.ownerId)).toBeGreaterThan(0);
  } finally {
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = (globalThis as any).__minicodeTestFilePicker.original;
      delete (globalThis as any).__minicodeTestFilePicker;
    });
  }
}
