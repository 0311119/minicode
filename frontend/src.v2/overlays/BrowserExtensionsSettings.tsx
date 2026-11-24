import { useEffect } from "react";

export function BrowserExtensionsSettings({ onBack }: { onBack: () => void }) {
  // The current Electron host reports extensions.enabled=false. Native ya6P.sW
  // returns to Browser settings when its extension provider is unavailable.
  useEffect(onBack, [onBack]);
  return null;
}
