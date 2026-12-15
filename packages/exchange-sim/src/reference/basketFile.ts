import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { BasketFileSpec } from "./baskets";

/**
 * Read a basket definitions file (JSON, see BasketFileSpec), for the
 * servers' start-up. Server only: the browser simulator has no files. An
 * empty path means no file. A relative path is taken from `baseDir`
 * (default: the working directory).
 */
export const readBasketFile = (
  path: string,
  baseDir = process.cwd(),
): BasketFileSpec | undefined => {
  if (!path.trim()) return undefined;
  const fullPath = resolve(baseDir, path.trim());
  let text: string;
  try {
    text = readFileSync(fullPath, "utf8");
  } catch (err) {
    throw Error(
      `exchangeSim.basketFile: cannot read ${fullPath} (${(err as Error).message})`,
    );
  }
  try {
    return JSON.parse(text) as BasketFileSpec;
  } catch (err) {
    throw Error(
      `exchangeSim.basketFile: ${fullPath} is not valid JSON (${(err as Error).message})`,
    );
  }
};
