import type { SeededUser } from "@heswell/trading-features/src/seededUsers";
import { usePortalLogout } from "@vuu-ui/core/portal";
import { useEffect, useRef } from "react";
import { MenuFlyout } from "./MenuFlyout";
import { initialsOf, USER_GROUPS } from "./users";

import "./SwitchUserMenu.css";

const classBase = "standaloneSwitchUser";
const LOG_OUT = ".vuuPortalNavUserMenu-logout";
/** Not `menuitem`: one of the users is the current one. */
const USER = '[role="menuitemradio"]';

export interface SwitchUserMenuProps {
  /** Called once the current user's state is saved; undefined: log out. */
  onLeave: (next: SeededUser | undefined) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  user: SeededUser;
}

/**
 * Switch user in the portal's user menu (design: docs/design/
 * standalone-users, 2A): a list of the users beside the menu. It also
 * handles the menu's own Log out, which does nothing in local mode.
 */
export const SwitchUserMenu = ({
  onLeave,
  onOpenChange,
  open,
  user,
}: SwitchUserMenuProps) => {
  const saveAndLogOut = usePortalLogout();
  const ref = useRef<HTMLDivElement>(null);
  const leaving = useRef(false);

  const leave = async (next: SeededUser | undefined) => {
    if (leaving.current) return;
    leaving.current = true;
    await saveAndLogOut();
    onLeave(next);
  };
  const leaveRef = useRef(leave);
  leaveRef.current = leave;

  useEffect(() => {
    const logOut = ref.current
      ?.closest('[role="menu"]')
      ?.querySelector(LOG_OUT);
    const onClick = (event: Event) => {
      event.stopPropagation();
      void leaveRef.current(undefined);
    };
    logOut?.addEventListener("click", onClick);
    return () => logOut?.removeEventListener("click", onClick);
  }, []);

  return (
    <div ref={ref} role="none">
      <MenuFlyout
        initialFocus={`${USER}[aria-checked="true"]`}
        itemSelector={USER}
        label="Switch user"
        onOpenChange={onOpenChange}
        open={open}
      >
        {USER_GROUPS.map(({ title, users }) => (
          // biome-ignore lint/a11y/useSemanticElements: a group of menu items
          <div aria-label={title} key={title} role="group">
            <div aria-hidden="true" className="standaloneFlyout-heading">
              {title}
            </div>
            {users.map((other) => {
              const current = other.username === user.username;
              return (
                <button
                  aria-checked={current}
                  className={`${classBase}-user`}
                  key={other.username}
                  onClick={() =>
                    current ? onOpenChange(false) : void leave(other)
                  }
                  role="menuitemradio"
                  tabIndex={-1}
                  type="button"
                >
                  <span aria-hidden="true" className="standaloneAvatar">
                    {initialsOf(other)}
                  </span>
                  {other.name}
                  {current ? (
                    <span aria-hidden="true" className={`${classBase}-tick`}>
                      ✓
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ))}
      </MenuFlyout>
    </div>
  );
};
