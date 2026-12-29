import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  createPrefixedSettingsStorage,
  LAST_ACCOUNT_STORAGE_KEY,
  useLastAccount,
  UserSettingsProvider,
  type UserSettingsStorage,
} from "../src";

const wrapperFor =
  (storage: UserSettingsStorage) =>
  ({ children }: { children: ReactNode }) => (
    <UserSettingsProvider storage={storage}>{children}</UserSettingsProvider>
  );

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("useLastAccount", () => {
  test("defaults to localStorage", () => {
    const { result } = renderHook(() => useLastAccount());
    expect(result.current.read()).toBeUndefined();
    act(() => result.current.write("ACC-US-01"));
    expect(result.current.read()).toBe("ACC-US-01");
    expect(localStorage.getItem(LAST_ACCOUNT_STORAGE_KEY)).toBe("ACC-US-01");
  });

  test("prefixed storage keeps each user's own", () => {
    const [alice, bob] = ["alice.", "bob."].map(
      (prefix) =>
        renderHook(() => useLastAccount(), {
          wrapper: wrapperFor(createPrefixedSettingsStorage(prefix)),
        }).result,
    );
    act(() => alice.current.write("ACC-US-01"));
    expect(bob.current.read()).toBeUndefined();
    act(() => bob.current.write("ACC-US-02"));
    expect(alice.current.read()).toBe("ACC-US-01");
  });

  test("a storage that answers with a promise is read once loaded", async () => {
    const { result } = renderHook(() => useLastAccount(), {
      wrapper: wrapperFor({
        getItem: async () => "ACC-EU-01",
        setItem: async () => undefined,
      }),
    });
    expect(result.current.read()).toBeUndefined();
    await waitFor(() => expect(result.current.read()).toBe("ACC-EU-01"));
  });
});
