import { tradingRemoteModules } from "@heswell/trading-features/src/remoteModules";
import {
  portalRolesOf,
  profileOf,
  type SeededUser,
} from "@heswell/trading-features/src/seededUsers";
import { App, PORTAL_ID } from "@heswell/trading-portal-host/src/App";
import {
  createPrefixedSettingsStorage,
  UserSettingsProvider,
} from "@heswell/trading-ui";
import { AuthenticationProvider, type LocalVuuServer } from "@vuu-ui/core";
import { useMemo } from "react";
import { toBrowserPath } from "./basePath";
import type { DemoControls } from "./demo";
import { StandaloneMenuItems } from "./StandaloneMenuItems";

/**
 * Every feature's base URL: they are chunks of this app, so they share one
 * config.json (public/features), which names the trading connection.
 */
const FEATURES_URL = toBrowserPath("/features");

export interface StandaloneAppProps {
  demo: DemoControls;
  localServers: LocalVuuServer[];
  /**
   * The signed-in user. engine-local ties each viewport to its current user,
   * so call `setCurrentUser` before rendering and key this by user.
   */
  user: SeededUser;
  /** The user logged out (undefined) or switched to another. */
  onLeave: (next: SeededUser | undefined) => void;
}

/** The portal host on in-browser Vuu servers, in place of Keycloak login. */
export const StandaloneApp = ({
  demo,
  localServers,
  onLeave,
  user,
}: StandaloneAppProps) => {
  const { authorizations, id, identity, registry, settings } = useMemo(() => {
    const accessRoles = portalRolesOf(user);
    // settings kept in the browser outside the portal's own saved state
    const id = `${PORTAL_ID}.${user.username}`;
    return {
      settings: createPrefixedSettingsStorage(`${id}.`),
      // the portal and trading connections share one session in local mode
      authorizations: [...user.roles, ...accessRoles],
      id,
      identity: { ...profileOf(user), userName: user.username },
      registry: {
        modules: tradingRemoteModules({
          accessRoles,
          mfUrl: () => FEATURES_URL,
        }),
      },
    };
  }, [user]);
  const userMenuItems = useMemo(
    () => <StandaloneMenuItems demo={demo} onLeave={onLeave} user={user} />,
    [demo, onLeave, user],
  );
  const defaultInstruments = useMemo(
    () => demo.channels(user.username),
    [demo, user],
  );
  return (
    <AuthenticationProvider
      authorizations={authorizations}
      localServers={localServers}
      mode="local"
      registry={registry}
      user={identity}
    >
      <UserSettingsProvider storage={settings}>
        <App
          colourModeId={id}
          defaultInstruments={defaultInstruments}
          environment="Demo"
          userMenuItems={userMenuItems}
        />
      </UserSettingsProvider>
    </AuthenticationProvider>
  );
};
