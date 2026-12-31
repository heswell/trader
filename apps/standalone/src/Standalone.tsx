import type { SeededUser } from "@heswell/trading-features/src/seededUsers";
import { setCurrentUser } from "@heswell/trading-test-data";
import { getInstrumentLinkBus } from "@heswell/trading-ui";
import type { LocalVuuServer } from "@vuu-ui/core";
import { useCallback, useEffect, useState } from "react";
import { toAppPath, toBrowserPath } from "./basePath";
import type { DemoControls } from "./demo";
import { readInitialSession, rememberUser } from "./session";
import { SignIn } from "./SignIn";
import { StandaloneApp } from "./StandaloneApp";
import { isSupervisor } from "./users";

/** Every user has this workspace; the others are one user's own. */
const SHARED_WORKSPACE = "/workspaces/trader";
const MAX_PAINT_WAIT_MS = 250;
const DESK_OVERVIEW = "/oversight/desk";

/** The page a user starts on: one full of live data, not the landing page. */
const homeOf = (user: SeededUser) =>
  isSupervisor(user) ? DESK_OVERVIEW : SHARED_WORKSPACE;

const goTo = (path: string) => {
  const { hash, search } = window.location;
  window.history.replaceState(
    null,
    "",
    `${toBrowserPath(path)}${search}${hash}`,
  );
};

/** From the root to the user's own start page; other addresses are kept. */
const openHome = (user: SeededUser | undefined) => {
  if (user && toAppPath(window.location.pathname) === "/") goTo(homeOf(user));
};

/**
 * engine-local ties each viewport to the user current when it is created,
 * so set them before the portal renders.
 */
const setEngineUser = (user: SeededUser | undefined) =>
  setCurrentUser(
    user && { authorizations: [...user.roles], name: user.username },
  );

export interface Market {
  demo: DemoControls;
  localServers: LocalVuuServer[];
}

export interface StandaloneProps {
  /**
   * Creates the engines. It keeps the browser busy for a second or two, so
   * it is called once the first page has been painted.
   */
  createMarket: () => Market;
}

/**
 * The sign-in page, or the portal as the signed-in user. The engines are
 * outside React, so the market and orders outlast a user.
 */
export const Standalone = ({ createMarket }: StandaloneProps) => {
  const [market, setMarket] = useState<Market>();
  const [{ unknownUser, user }, setSession] = useState(() => {
    const initial = readInitialSession();
    setEngineUser(initial.user);
    openHome(initial.user);
    return initial;
  });

  const signIn = useCallback((next: SeededUser | undefined) => {
    rememberUser(next);
    setEngineUser(next);
    openHome(next);
    setSession({ user: next });
  }, []);

  const leave = useCallback(
    (next: SeededUser | undefined) => {
      // the instruments on the channels are the last user's
      getInstrumentLinkBus().clear();
      const pathname = toAppPath(window.location.pathname);
      // pages the next user may not have: their own start page instead
      if (pathname.startsWith("/workspaces/") || pathname === DESK_OVERVIEW)
        goTo("/");
      signIn(next);
    },
    [signIn],
  );

  useEffect(() => {
    let live = true;
    const start = () => {
      if (!live) return;
      live = false;
      setMarket(createMarket());
    };
    // The frame callback runs before a paint, the timer in it after. A
    // window that is hidden or covered gets no frames, so do not wait long.
    const frame = requestAnimationFrame(() => setTimeout(start));
    const timer = setTimeout(start, MAX_PAINT_WAIT_MS);
    return () => {
      live = false;
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [createMarket]);

  if (user && !market)
    return <output className="standaloneStarting">Starting the market…</output>;
  return user && market ? (
    <StandaloneApp
      demo={market.demo}
      key={user.username}
      localServers={market.localServers}
      onLeave={leave}
      user={user}
    />
  ) : (
    <SignIn onSignIn={signIn} unknownUser={unknownUser} />
  );
};
