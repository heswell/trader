import { PortalNavUserMenuItem } from "@vuu-ui/core/portal";
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { moveFocus } from "./moveFocus";

import "./MenuFlyout.css";

const classBase = "standaloneFlyout";
const GAP = 4;

export interface MenuFlyoutProps {
  children: ReactNode;
  /** Selector of the elements ↑ ↓ move between. */
  itemSelector: string;
  /** Selector of the element focused on opening. Default: the first item. */
  initialFocus?: string;
  label: string;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}

/**
 * An item of the portal's user menu that opens a list beside it (design:
 * docs/design/standalone-users, 2A). → or a click opens, ← or Escape closes.
 *
 * The list is inside the menu's element, positioned `fixed`, because the
 * menu closes when focus or a press goes outside that element.
 */
export const MenuFlyout = ({
  children,
  initialFocus,
  itemSelector,
  label,
  onOpenChange,
  open,
}: MenuFlyoutProps) => {
  const itemRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ bottom: number; left: number }>();
  const focusRef = useRef(initialFocus ?? itemSelector);

  const shown = open && position !== undefined;
  useEffect(() => {
    if (shown)
      listRef.current?.querySelector<HTMLElement>(focusRef.current)?.focus();
  }, [shown]);

  const openList = () => {
    const menu = itemRef.current?.closest<HTMLElement>('[role="menu"]');
    const view = menu?.ownerDocument.defaultView;
    if (!menu || !view) return;
    const { bottom, right } = menu.getBoundingClientRect();
    setPosition({ bottom: view.innerHeight - bottom, left: right + GAP });
    onOpenChange(true);
  };
  const closeList = () => {
    onOpenChange(false);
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
    } else if (moveFocus(event, itemSelector)) event.stopPropagation();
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
        {label}
      </PortalNavUserMenuItem>
      {shown ? (
        <div
          aria-label={label}
          className={`${classBase}-list`}
          onKeyDown={onListKeyDown}
          ref={listRef}
          role="menu"
          style={position}
          tabIndex={-1}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
};
