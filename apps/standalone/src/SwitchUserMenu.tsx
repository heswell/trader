import type { SeededUser } from "@heswell/trading-features/src/seededUsers";
import { PortalNavUserMenuItem, usePortalLogout } from "@vuu-ui/core/portal";
import {
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { moveFocus } from "./moveFocus";
import { initialsOf, USER_GROUPS } from "./users";

import "./SwitchUserMenu.css";

const classBase = "standaloneSwitchUser";
const LOG_OUT = ".vuuPortalNavUserMenu-logout";
/** Not `menuitem`: ↑ ↓ in the user menu pass over the list's users. */
const USER = '[role="menuitemradio"]';
const GAP = 4;

export interface SwitchUserMenuProps {
  /** Called once the current user's state is saved; undefined: log out. */
  onLeave: (next: SeededUser | undefined) => void;
  user: SeededUser;
}

/**
 * Switch user in the portal's user menu (design: docs/design/
 * standalone-users, 2A): a list of the users beside the menu. It also
 * handles the menu's own Log out, which does nothing in local mode.
 *
 * The list is inside the menu's element, positioned `fixed`, because the
 * menu closes when focus or a press goes outside that element.
 */
export const SwitchUserMenu = ({ onLeave, user }: SwitchUserMenuProps) => {
  const saveAndLogOut = usePortalLogout();
  const itemRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ bottom: number; left: number }>();
  const open = position !== undefined;
  const leaving = useRef(false);

  const leave = async (next: SeededUser | undefined) => {
    if (leaving.current) return;
    leaving.current = true;
    await saveAndLogOut();
    onLeave(next);
  };
  const leaveRef = useRef(leave);
  leaveRef.current = leave;

  const menuOf = () => itemRef.current?.closest<HTMLElement>('[role="menu"]');

  useEffect(() => {
    const logOut = itemRef.current
      ?.closest('[role="menu"]')
      ?.querySelector(LOG_OUT);
    const onClick = (event: Event) => {
      event.stopPropagation();
      void leaveRef.current(undefined);
    };
    logOut?.addEventListener("click", onClick);
    return () => logOut?.removeEventListener("click", onClick);
  }, []);

  useEffect(() => {
    if (open)
      listRef.current
        ?.querySelector<HTMLElement>(`${USER}[aria-checked="true"]`)
        ?.focus();
  }, [open]);

  const openList = () => {
    const menu = menuOf();
    const view = menu?.ownerDocument.defaultView;
    if (!menu || !view) return;
    const { bottom, right } = menu.getBoundingClientRect();
    setPosition({ bottom: view.innerHeight - bottom, left: right + GAP });
  };
  const closeList = () => {
    setPosition(undefined);
    itemRef.current?.querySelector("button")?.focus();
  };

  const onItemClick = (event: MouseEvent) => {
    event.preventDefault(); // keeps the menu open
    if (open) closeList();
    else openList();
  };
  const onItemKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "ArrowRight") return;
    event.preventDefault();
    openList();
  };
  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft" || event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeList();
    } else if (moveFocus(event, USER)) event.stopPropagation();
  };

  return (
    <div className={classBase} ref={itemRef} role="none">
      <PortalNavUserMenuItem
        aria-expanded={open}
        aria-haspopup="menu"
        endAdornment="›"
        onClick={onItemClick}
        onKeyDown={onItemKeyDown}
      >
        Switch user
      </PortalNavUserMenuItem>
      {position ? (
        <div
          aria-label="Switch user"
          className={`${classBase}-list`}
          onKeyDown={onListKeyDown}
          ref={listRef}
          role="menu"
          style={position}
          tabIndex={-1}
        >
          {USER_GROUPS.map(({ title, users }) => (
            // biome-ignore lint/a11y/useSemanticElements: a group of menu items
            <div aria-label={title} key={title} role="group">
              <div aria-hidden="true" className={`${classBase}-group`}>
                {title}
              </div>
              {users.map((other) => {
                const current = other.username === user.username;
                return (
                  <button
                    aria-checked={current}
                    className={`${classBase}-user`}
                    key={other.username}
                    onClick={() => (current ? closeList() : void leave(other))}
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
        </div>
      ) : null}
    </div>
  );
};
