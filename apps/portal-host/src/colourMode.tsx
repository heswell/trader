import {
  type ApplicationStateStore,
  type PortalPersistenceService,
  useOptionalPortalPersistence,
} from "@vuu-ui/core/portal";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

/** The user's choice: a fixed mode, or follow the operating system. */
export type ColourModeSetting = "light" | "dark" | "system";
export type ColourMode = "light" | "dark";

export const COLOUR_MODE_SETTINGS: readonly ColourModeSetting[] = [
  "light",
  "dark",
  "system",
];

export const COLOUR_MODE_LABELS: Record<ColourModeSetting, string> = {
  light: "Light",
  dark: "Dark",
  system: "System",
};

export const DEFAULT_COLOUR_MODE: ColourModeSetting = "system";

/**
 * The portal saved-state document that holds the colour mode, listed as
 * "Appearance" in the Saved state dialog.
 */
export const APPEARANCE_STATE_KEY = "trader.appearance";
export const APPEARANCE_STATE_VERSION = 1;
export const APPEARANCE_STATE_TITLE = "Appearance";
export const COLOUR_MODE_STATE_KEY = "colourMode";

export const isColourModeSetting = (
  value: unknown,
): value is ColourModeSetting =>
  typeof value === "string" &&
  (COLOUR_MODE_SETTINGS as readonly string[]).includes(value);

export const resolveColourMode = (
  setting: ColourModeSetting,
  systemDark: boolean,
): ColourMode =>
  setting === "system" ? (systemDark ? "dark" : "light") : setting;

/**
 * The last mode chosen in this browser, read before the portal's saved
 * state has loaded so the first paint is already in the right mode. The
 * saved state (per user) wins once it loads.
 */
const cacheKey = (portalId: string) => `${portalId}.colourMode`;

const readCachedSetting = (portalId: string): ColourModeSetting => {
  try {
    const value = localStorage.getItem(cacheKey(portalId));
    return isColourModeSetting(value) ? value : DEFAULT_COLOUR_MODE;
  } catch {
    return DEFAULT_COLOUR_MODE;
  }
};

const writeCachedSetting = (portalId: string, setting: ColourModeSetting) => {
  try {
    localStorage.setItem(cacheKey(portalId), setting);
  } catch {
    // storage unavailable: the saved state still has it
  }
};

const DARK_QUERY = "(prefers-color-scheme: dark)";

const subscribeSystemDark = (onChange: () => void) => {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const query = window.matchMedia(DARK_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

const getSystemDark = () =>
  typeof window !== "undefined" && !!window.matchMedia?.(DARK_QUERY).matches;

/** Whether the operating system asks for dark, kept up to date. */
export const useSystemDark = () =>
  useSyncExternalStore(subscribeSystemDark, getSystemDark, () => false);

export interface ColourModeState {
  /** What the user chose. */
  setting: ColourModeSetting;
  setSetting: (setting: ColourModeSetting) => void;
  /** The mode in effect: `setting`, with System resolved. */
  mode: ColourMode;
}

const ColourModeContext = createContext<ColourModeState | undefined>(undefined);

/** The colour mode setting, outside a ColourModeProvider undefined. */
export const useOptionalColourMode = () => useContext(ColourModeContext);

/**
 * Holds the portal's colour mode. Wrap the PortalShell in it and pass the
 * `mode` it gives to the shell; render ColourModePersistence inside the
 * shell to keep the setting in the user's saved state.
 */
export const ColourModeProvider = ({
  children,
  portalId,
}: {
  children: (mode: ColourMode) => ReactNode;
  portalId: string;
}) => {
  const [setting, setSettingState] = useState(() =>
    readCachedSetting(portalId),
  );
  const systemDark = useSystemDark();
  const setSetting = useCallback(
    (next: ColourModeSetting) => {
      setSettingState(next);
      writeCachedSetting(portalId, next);
    },
    [portalId],
  );
  const mode = resolveColourMode(setting, systemDark);
  const value = useMemo(
    () => ({ mode, setSetting, setting }),
    [mode, setSetting, setting],
  );
  return (
    <ColourModeContext.Provider value={value}>
      {children(mode)}
    </ColourModeContext.Provider>
  );
};

const getAppearanceStore = (
  service: PortalPersistenceService,
): ApplicationStateStore =>
  service.getStore(APPEARANCE_STATE_KEY, APPEARANCE_STATE_VERSION, {
    title: APPEARANCE_STATE_TITLE,
  });

/**
 * Keeps the colour mode in the portal's saved state (per user): restores it
 * once the saved state has loaded, then saves each change. Render it once
 * inside the portal shell, within a ColourModeProvider; it renders nothing.
 */
export const ColourModePersistence = () => {
  const service = useOptionalPortalPersistence();
  const colour = useOptionalColourMode();
  const store = useMemo(
    () =>
      service && !service.isDisposed()
        ? getAppearanceStore(service)
        : undefined,
    [service],
  );
  const colourRef = useRef(colour);
  colourRef.current = colour;
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    if (!service || service.isDisposed()) return;
    return service.markOpen(APPEARANCE_STATE_KEY, APPEARANCE_STATE_VERSION);
  }, [service]);

  useEffect(() => {
    if (!store) return;
    let live = true;
    store.ready.then(
      () => {
        if (!live) return;
        const saved = store.get(COLOUR_MODE_STATE_KEY);
        const current = colourRef.current;
        if (isColourModeSetting(saved) && current?.setting !== saved) {
          current?.setSetting(saved);
        }
        setRestored(true);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [store]);

  const setting = colour?.setting;
  useEffect(() => {
    if (!restored || !store || !setting) return;
    if (store.get(COLOUR_MODE_STATE_KEY) === setting) return;
    try {
      store.set(COLOUR_MODE_STATE_KEY, setting);
    } catch (err) {
      console.warn("[colour-mode] unable to save the colour mode", err);
    }
  }, [restored, setting, store]);

  return null;
};
