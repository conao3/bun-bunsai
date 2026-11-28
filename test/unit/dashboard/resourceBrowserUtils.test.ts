import { expect, test } from "bun:test";
import { fmtEpochSeconds } from "../../../apps/dashboard/src/resourceBrowserUtils.ts";

test("fmtEpochSeconds reads the value as seconds since the epoch", () => {
  expect(fmtEpochSeconds(1795895624)).toBe(
    new Date("2026-11-28T19:53:44Z").toLocaleString(),
  );
});
