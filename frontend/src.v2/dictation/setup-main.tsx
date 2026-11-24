import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { LanguageProvider, resolveLocale } from "../i18n";
import { dictationSetupRuntime } from "../desktop/dictation-runtime";
import { DictationSetupWindow } from "./DictationSetupWindow";
import "../styles/tokens.css";
import "../reset.css";
import "./DictationSetupWindow.css";

const runtime = dictationSetupRuntime()!;
document.documentElement.setAttribute("data-minicode-window-type", "electron");
createRoot(document.getElementById("root")!).render(<StrictMode>
  <LanguageProvider locale={resolveLocale(null, runtime.locale)}>
    <DictationSetupWindow runtime={runtime} />
  </LanguageProvider>
</StrictMode>);
