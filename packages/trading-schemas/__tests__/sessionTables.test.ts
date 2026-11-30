import { expect, test } from "bun:test";
import { omsSessionTables } from "../src";
import { createOmsSessionTableDefs, createOmsTableDefs } from "../src/server";

test("each session table has a blueprint, and its source table is editable", () => {
  expect(omsSessionTables.map(({ name }) => name)).toEqual([
    "edit-limitSetup",
    "edit-limitTree",
    "edit-limitTemplateLimits",
    "import-limitTemplateLimits",
  ]);
  expect(
    Object.values(createOmsTableDefs())
      .filter(({ editable }) => editable)
      .map(({ name }) => name),
  ).toEqual(["limitSetup", "limitTemplateLimits", "limitTree"]);
  expect(
    createOmsSessionTableDefs()
      .filter(({ columns }) => columns.some((c) => c.name === "vuuRowNum"))
      .map(({ name }) => name),
  ).toEqual(["import-limitTemplateLimits"]);
});
