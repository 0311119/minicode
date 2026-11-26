import { createElement } from "react";
import { embeddedBrowserClearBrowsingData, type BrowserDataType } from "../desktop/runtime";
import { translateApp, type TranslationKey } from "../i18n";
import { ClearBrowsingDataDialog } from "../overlays/ClearBrowsingDataDialog";
import { mountDialog, showConfirm } from "../overlays/DialogService";
import { pushToast } from "../overlays/ToastContainer";

const DATA_LABEL_KEYS: Record<BrowserDataType, TranslationKey> = {
  cookies: "Cookie",
  siteData: "网站数据",
  cache: "缓存的图片和文件",
  downloads: "下载记录",
  history: "浏览历史",
  formData: "自动填充表单数据",
  siteSettings: "网站设置",
};

export async function clearBrowserData(dataType?: BrowserDataType): Promise<boolean> {
  if (!dataType) {
    return mountDialog<boolean>((finish) => createElement(ClearBrowsingDataDialog, { onResult: finish }));
  }
  const label = translateApp(DATA_LABEL_KEYS[dataType]);
  if (!await showConfirm({
    title: translateApp("清除{label}", { label }),
    message: translateApp("清除内置浏览器的{label}？", { label }),
    confirmLabel: translateApp("清除"),
    danger: true,
  })) return false;
  const dataTypes: BrowserDataType[] = dataType === "siteData" ? ["cookies", "siteData"] : [dataType];
  const cleared = await embeddedBrowserClearBrowsingData({ dataTypes, timeRange: "allTime" });
  if (cleared === false) throw new Error(translateApp("无法清除浏览数据"));
  pushToast(translateApp("{label}已清除", { label }), "success");
  return true;
}
