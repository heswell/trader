import { useEffect, useMemo, useState } from "react";
import { useUserSettingsStorage } from "./userSettingsStorage";

/** The account last traded from, shared by the ticket, ladder and basket views. */
export const LAST_ACCOUNT_STORAGE_KEY = "trading.orderTicket.lastAccount";

export interface LastAccount {
  read(): string | undefined;
  write(account: string): void;
}

const isPromise = <T>(value: T | Promise<T>): value is Promise<T> =>
  value instanceof Promise;

/**
 * The last account used, kept in the user's settings (the nearest
 * UserSettingsProvider, localStorage by default). From a storage that
 * answers with a promise it is known once loaded, when the returned object
 * changes.
 */
export const useLastAccount = (): LastAccount => {
  const storage = useUserSettingsStorage();
  const [loaded, setLoaded] = useState<string>();

  useEffect(() => {
    let live = true;
    setLoaded(undefined);
    try {
      const value = storage.getItem(LAST_ACCOUNT_STORAGE_KEY);
      if (isPromise(value))
        value.then(
          (account) => live && setLoaded(account ?? undefined),
          () => undefined,
        );
    } catch {
      // storage unavailable: there is no last account
    }
    return () => {
      live = false;
    };
  }, [storage]);

  return useMemo(
    () => ({
      read: () => {
        try {
          const value = storage.getItem(LAST_ACCOUNT_STORAGE_KEY);
          return isPromise(value) ? loaded : (value ?? undefined);
        } catch {
          return undefined;
        }
      },
      write: (account) => {
        try {
          const written = storage.setItem(LAST_ACCOUNT_STORAGE_KEY, account);
          if (isPromise(written)) written.catch(() => undefined);
        } catch {
          // storage unavailable (private mode, sandboxed iframe)
        }
      },
    }),
    [loaded, storage],
  );
};
