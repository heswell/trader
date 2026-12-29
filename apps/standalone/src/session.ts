import type { SeededUser } from "@heswell/trading-features/src/seededUsers";
import { findUser } from "./users";

/** The signed-in user, for this tab: a reload keeps them, a new tab asks. */
const USER_KEY = "trader-standalone.user";
const USER_PARAM = "user";

export const rememberUser = (user: SeededUser | undefined) => {
  try {
    if (user) sessionStorage.setItem(USER_KEY, user.username);
    else sessionStorage.removeItem(USER_KEY);
  } catch {
    // storage unavailable: a reload asks again
  }
};

const rememberedUser = () => {
  try {
    return findUser(sessionStorage.getItem(USER_KEY));
  } catch {
    return undefined;
  }
};

export interface InitialSession {
  /** The name in `?user=` when nobody is called that. */
  unknownUser?: string;
  user?: SeededUser;
}

/**
 * Who the page opens as: `?user=sam` first, else the tab's user. The
 * parameter is taken out of the address, so a reload after switching user
 * does not switch back.
 */
export const readInitialSession = (): InitialSession => {
  const url = new URL(window.location.href);
  const requested = url.searchParams.get(USER_PARAM);
  if (requested === null) return { user: rememberedUser() };
  url.searchParams.delete(USER_PARAM);
  window.history.replaceState(window.history.state, "", url);
  const user = findUser(requested.trim().toLowerCase());
  rememberUser(user);
  return user ? { user } : { unknownUser: requested };
};
