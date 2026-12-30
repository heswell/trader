import { tradingRemoteModules } from "@heswell/trading-features/src/remoteModules";
import { App } from "@heswell/trading-portal-host/src/App";
import { AuthenticationProvider, type LocalVuuServer } from "@vuu-ui/core";
import { useMemo } from "react";
import { accessRolesOf, type StandaloneUser } from "./user";

/**
 * Every feature's base URL: they are chunks of this app, so they share one
 * config.json (public/features), which names the trading connection.
 */
const FEATURES_URL = "/features";

export interface StandaloneAppProps {
  localServers: LocalVuuServer[];
  /**
   * The signed-in user. engine-local ties each viewport to its current user,
   * so call `setCurrentUser` before rendering and key this by user.
   */
  user: StandaloneUser;
}

/** The portal host on in-browser Vuu servers, in place of Keycloak login. */
export const StandaloneApp = ({ localServers, user }: StandaloneAppProps) => {
  const { authorizations, identity, registry } = useMemo(() => {
    const accessRoles = accessRolesOf(user);
    return {
      // the portal and trading connections share one session in local mode
      authorizations: [...user.roles, ...accessRoles],
      identity: { userName: user.username },
      registry: {
        modules: tradingRemoteModules({
          accessRoles,
          mfUrl: () => FEATURES_URL,
        }),
      },
    };
  }, [user]);
  return (
    <AuthenticationProvider
      authorizations={authorizations}
      localServers={localServers}
      mode="local"
      registry={registry}
      user={identity}
    >
      <App environment="Demo" />
    </AuthenticationProvider>
  );
};
