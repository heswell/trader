import type { SeededUser } from "@heswell/trading-features/src/seededUsers";
import { setCurrentUser } from "@heswell/trading-test-data";
import { getInstrumentLinkBus } from "@heswell/trading-ui";
import type { LocalVuuServer } from "@vuu-ui/core";
import { useCallback, useState } from "react";
import { readInitialSession, rememberUser } from "./session";
import { SignIn } from "./SignIn";
import { StandaloneApp } from "./StandaloneApp";

/** Every user has this workspace; the others are one user's own. */
const SHARED_WORKSPACE = "/workspaces/trader";

/**
 * engine-local ties each viewport to the user current when it is created,
 * so set them before the portal renders.
 */
const setEngineUser = (user: SeededUser | undefined) =>
  setCurrentUser(
    user && { authorizations: [...user.roles], name: user.username },
  );

export interface StandaloneProps {
  localServers: LocalVuuServer[];
}

/**
 * The sign-in page, or the portal as the signed-in user. The engines are
 * outside it (bootstrap.tsx), so the market and orders outlast a user.
 */
export const Standalone = ({ localServers }: StandaloneProps) => {
  const [{ unknownUser, user }, setSession] = useState(() => {
    const initial = readInitialSession();
    setEngineUser(initial.user);
    return initial;
  });

  const signIn = useCallback((next: SeededUser | undefined) => {
    rememberUser(next);
    setEngineUser(next);
    setSession({ user: next });
  }, []);

  const leave = useCallback(
    (next: SeededUser | undefined) => {
      // the instruments on the channels are the last user's
      getInstrumentLinkBus().clear();
      const { pathname } = window.location;
      if (pathname.startsWith("/workspaces/") && pathname !== SHARED_WORKSPACE)
        window.history.replaceState(null, "", "/");
      signIn(next);
    },
    [signIn],
  );

  return user ? (
    <StandaloneApp
      key={user.username}
      localServers={localServers}
      onLeave={leave}
      user={user}
    />
  ) : (
    <SignIn onSignIn={signIn} unknownUser={unknownUser} />
  );
};
