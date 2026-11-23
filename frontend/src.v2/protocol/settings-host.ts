import { runtime, type PersonalizationHost } from "../desktop/runtime";

export const currentSettingsHost = (): PersonalizationHost => {
  const host = runtime()?.remoteHost;
  return host ? { id: host.id, displayName: host.displayName, kind: host.kind } : { id: "local", displayName: "Local", kind: "local" };
};
