import type { KeyboardEvent } from "react";

/**
 * ↑ ↓ Home End move focus among the elements matching `selector` inside
 * the element the handler is on. Returns whether the key was one of them.
 */
export const moveFocus = (
  event: KeyboardEvent<HTMLElement>,
  selector: string,
) => {
  const items = [
    ...event.currentTarget.querySelectorAll<HTMLElement>(selector),
  ];
  const index = items.indexOf(
    event.currentTarget.ownerDocument.activeElement as HTMLElement,
  );
  const last = items.length - 1;
  const next = {
    ArrowDown: index >= last ? 0 : index + 1,
    ArrowUp: index <= 0 ? last : index - 1,
    End: last,
    Home: 0,
  }[event.key];
  if (next === undefined) return false;
  event.preventDefault();
  items[next]?.focus();
  return true;
};
