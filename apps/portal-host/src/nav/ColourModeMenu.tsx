import clsx from "clsx";
import { type KeyboardEvent, type ReactNode, useRef } from "react";
import {
  COLOUR_MODE_LABELS,
  COLOUR_MODE_SETTINGS,
  type ColourModeSetting,
  useOptionalColourMode,
} from "../colourMode";

const classBase = "traderColourMode";

const icon = (children: ReactNode) => (
  <svg
    aria-hidden="true"
    fill="none"
    height="12"
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeWidth="2"
    viewBox="0 0 24 24"
    width="12"
  >
    {children}
  </svg>
);

const ICONS: Record<ColourModeSetting, ReactNode> = {
  light: icon(
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>,
  ),
  dark: icon(<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />),
  system: icon(
    <>
      <rect height="12" rx="1.5" width="18" x="3" y="4" />
      <path d="M8 20h8M12 16v4" />
    </>,
  ),
};

/** A small heading over a group of user menu items. */
export const UserMenuHeading = ({ children }: { children: ReactNode }) => (
  <div aria-hidden="true" className="traderNavMenuHeading">
    {children}
  </div>
);

/**
 * The colour mode in the user menu, under Appearance: Light, Dark and
 * System as one raised toggle group. Each option is a menu item, so ↑ ↓
 * reach it with the rest of the menu; ← → move along the group and choose
 * as they go. Choosing changes the mode at once and leaves the menu open.
 * Renders nothing outside a ColourModeProvider.
 */
export const ColourModeMenu = () => {
  const colour = useOptionalColourMode();
  const groupRef = useRef<HTMLDivElement>(null);
  if (!colour) return null;
  const { setSetting, setting } = colour;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step =
      event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const buttons = [
      ...(groupRef.current?.querySelectorAll<HTMLButtonElement>(
        `.${classBase}-option`,
      ) ?? []),
    ];
    const from = buttons.indexOf(event.target as HTMLButtonElement);
    const index = (Math.max(0, from) + step + buttons.length) % buttons.length;
    setSetting(COLOUR_MODE_SETTINGS[index]);
    buttons[index]?.focus();
  };

  return (
    <>
      <UserMenuHeading>Appearance</UserMenuHeading>
      {/* biome-ignore lint/a11y/useSemanticElements: a group of menu items inside role="menu", as the user menu's own groups are */}
      <div
        aria-label="Colour mode"
        className={classBase}
        onKeyDown={onKeyDown}
        ref={groupRef}
        role="group"
      >
        {COLOUR_MODE_SETTINGS.map((value) => {
          const selected = value === setting;
          return (
            <button
              aria-current={selected || undefined}
              className={clsx(
                `${classBase}-option`,
                selected && `${classBase}-optionSelected`,
              )}
              key={value}
              onClick={() => setSetting(value)}
              role="menuitem"
              tabIndex={-1}
              type="button"
            >
              {ICONS[value]}
              {COLOUR_MODE_LABELS[value]}
            </button>
          );
        })}
      </div>
    </>
  );
};
