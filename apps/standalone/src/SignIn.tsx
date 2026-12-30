import type { SeededUser } from "@heswell/trading-features/src/seededUsers";
import { useSystemDark } from "@heswell/trading-portal-host/src/colourMode";
import { VuuLogo } from "@vuu-ui/vuu-icons";
import { type KeyboardEvent, useEffect, useId, useRef } from "react";
import { moveFocus } from "./moveFocus";
import { describeUser, initialsOf, USER_GROUPS } from "./users";

import "./SignIn.css";

const classBase = "standaloneSignIn";

export interface SignInProps {
  onSignIn: (user: SeededUser) => void;
  /** A name from the address that matches nobody. */
  unknownUser?: string;
}

/**
 * Standalone mode's sign-in page (design: docs/design/standalone-users,
 * 1A): the seeded users by what they can do. ↑ ↓ move, Enter signs in.
 */
export const SignIn = ({ onSignIn, unknownUser }: SignInProps) => {
  const headingId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const dark = useSystemDark();

  useEffect(() => {
    listRef.current?.querySelector("button")?.focus();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) =>
    moveFocus(event, "button");

  return (
    <div
      className={`${classBase} salt-theme salt-theme-next vuu-theme salt-density-high`}
      data-accent="purple"
      data-corner="rounded"
      data-mode={dark ? "dark" : "light"}
    >
      <main className={`${classBase}-content`}>
        <div className={`${classBase}-brand`}>
          <VuuLogo />
          <span className={`${classBase}-product`}>Trader</span>
          <span className={`${classBase}-env`}>Demo</span>
        </div>
        <h1>Choose a user</h1>
        <p className={`${classBase}-intro`}>
          No password. Everyone shares one simulated market. You can switch user
          later.
        </p>
        {unknownUser === undefined ? null : (
          <output className={`${classBase}-unknown`}>
            There is no user called “{unknownUser}”. Choose one below.
          </output>
        )}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: moves focus between its buttons */}
        <div onKeyDown={onKeyDown} ref={listRef}>
          {USER_GROUPS.map(({ description, title, users }, i) => (
            <section aria-labelledby={`${headingId}-${i}`} key={title}>
              <div className={`${classBase}-group`}>
                <h2 id={`${headingId}-${i}`}>{title}</h2>
                <span>{description}</span>
              </div>
              {users.map((user) => {
                const { accounts, detail } = describeUser(user);
                return (
                  <button
                    className={`${classBase}-user`}
                    key={user.username}
                    onClick={() => onSignIn(user)}
                    type="button"
                  >
                    <span aria-hidden="true" className="standaloneAvatar">
                      {initialsOf(user)}
                    </span>
                    <span className={`${classBase}-who`}>
                      <span>
                        <strong>{user.name}</strong>{" "}
                        <span className={`${classBase}-username`}>
                          {user.username}
                        </span>
                      </span>
                      <span className={`${classBase}-detail`}>{detail}</span>
                    </span>
                    <span className={`${classBase}-accounts`}>{accounts}</span>
                  </button>
                );
              })}
            </section>
          ))}
        </div>
        <p className={`${classBase}-note`}>
          Everything runs in this browser tab. Reloading starts a new market and
          clears orders. Layouts are kept.
        </p>
      </main>
    </div>
  );
};
