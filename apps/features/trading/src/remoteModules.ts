import type { RemoteModuleDescriptor } from "@vuu-ui/core";
import {
  TRADING_FEATURES,
  type TradingAccessRole,
  type TradingFeature,
} from "./catalog";
import { navIconDataUri } from "./navIcons";

export interface TradingRemoteModulesOptions {
  /**
   * Navigation roles to list modules for, as the portal server does: a
   * module needs its own role, and a child module its parent's too. Omit
   * for every module.
   */
  accessRoles?: readonly TradingAccessRole[];
  /** Base URL of a feature: where its config.json is served. */
  mfUrl: (feature: TradingFeature) => string;
}

/**
 * The trading features as portal module descriptors, for hosts with no
 * portal server (standalone mode, tests). With one, the same catalog
 * reaches it as default-modules.yaml (scripts/stack/modules.ts).
 */
export const tradingRemoteModules = ({
  accessRoles,
  mfUrl,
}: TradingRemoteModulesOptions): RemoteModuleDescriptor[] => {
  const byKey = new Map(TRADING_FEATURES.map((f) => [f.key, f]));
  const allowed = (f: TradingFeature | undefined): boolean =>
    f === undefined ||
    accessRoles === undefined ||
    (accessRoles.includes(f.accessRole) &&
      allowed(f.parent ? byKey.get(f.parent) : undefined));
  return TRADING_FEATURES.filter(allowed).map((f) => ({
    accessRole: f.accessRole,
    clientIdentifier: f.name,
    description: f.description,
    enabled: true,
    id: f.id,
    mfComponent: f.expose.replace(/^\.\//, ""),
    mfScope: f.mfScope,
    mfUrl: mfUrl(f),
    name: f.name,
    navBadge: f.navBadge,
    navIconUrl: f.navIcon ? navIconDataUri(f.navIcon) : undefined,
    navLocation: f.location,
    navOrder: f.navOrder,
    notificationTopics: f.notificationTopics && [...f.notificationTopics],
    path: f.path,
    title: f.title,
    version: 1,
    ...(f.workspace ? { workspace: f.workspace } : {}),
  }));
};
