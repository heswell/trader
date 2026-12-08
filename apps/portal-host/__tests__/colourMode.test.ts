import { describe, expect, test } from "bun:test";
import { isColourModeSetting, resolveColourMode } from "../src/colourMode";

describe("colour mode", () => {
  test("System follows the operating system; Light and Dark are fixed", () => {
    expect(resolveColourMode("system", true)).toBe("dark");
    expect(resolveColourMode("system", false)).toBe("light");
    expect(resolveColourMode("light", true)).toBe("light");
    expect(resolveColourMode("dark", false)).toBe("dark");
  });

  test("only the three settings are accepted from saved state", () => {
    expect(isColourModeSetting("dark")).toBe(true);
    expect(isColourModeSetting("system")).toBe(true);
    expect(isColourModeSetting("sepia")).toBe(false);
    expect(isColourModeSetting(undefined)).toBe(false);
  });
});
