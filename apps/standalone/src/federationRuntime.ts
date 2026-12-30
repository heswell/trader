/**
 * Stands in for `@module-federation/enhanced/runtime` (rsbuild.config.ts
 * aliases it): vuu-ui's RemoteModule asks it for `<mfScope>/<mfComponent>`
 * and gets a chunk of this build instead of a remote.
 */
import { FEATURE_MODULES } from "./featureModules.generated";

export const init = () => undefined;

export const registerRemotes = () => undefined;

export const loadRemote = async (id: string): Promise<unknown> => {
  const load = FEATURE_MODULES[id];
  if (!load) throw Error(`No feature ${id} in the standalone build`);
  return load();
};
