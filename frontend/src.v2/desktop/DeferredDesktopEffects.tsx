import { useDesktopBehaviorPreferences } from "../hooks/useDesktopBehaviorPreferences";
import { useDesktopPets } from "../hooks/useDesktopPets";
import { useNativeDictation } from "../hooks/useNativeDictation";
import { useWorkspaceGit } from "../hooks/useWorkspaceGit";
import { useEffect } from "react";
import { startTaskPresenceMirror } from "./taskPresence";

/** Keep non-critical desktop observers out of the initial workbench module. */
export function DeferredDesktopEffects() {
  useEffect(startTaskPresenceMirror, []);
  useDesktopBehaviorPreferences();
  useDesktopPets();
  useNativeDictation();
  useWorkspaceGit();
  return null;
}
