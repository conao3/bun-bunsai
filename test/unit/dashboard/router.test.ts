import { describe, expect, test } from "bun:test";
import {
  buildLogPath,
  buildOverviewPath,
  buildResourcePath,
  buildResourceSvcPath,
  buildSettingsPath,
  buildSnapshotPath,
  parseRoute,
} from "../../../apps/dashboard/src/router.ts";

describe("parseRoute", () => {
  test("screens under /__dashboard", () => {
    expect(parseRoute("/__dashboard/overview")).toEqual({ screen: "overview" });
    expect(parseRoute("/__dashboard/log")).toEqual({
      screen: "log",
      requestId: null,
    });
    expect(parseRoute("/__dashboard/resources")).toEqual({
      screen: "resources",
      sel: null,
    });
    expect(parseRoute("/__dashboard/snapshots")).toEqual({
      screen: "snapshots",
    });
    expect(parseRoute("/__dashboard/settings")).toEqual({ screen: "settings" });
  });

  test("root, unknown path and malformed escape → null", () => {
    expect(parseRoute("/__dashboard/")).toBeNull();
    expect(parseRoute("/__dashboard/nope")).toBeNull();
    expect(parseRoute("/__dashboard/log/%E0%A4%A")).toBeNull();
  });
});

describe("path builders", () => {
  test("every path is served by the dashboard route", () => {
    for (const path of [
      buildOverviewPath(),
      buildLogPath(null),
      buildLogPath("id-1"),
      buildResourcePath(null),
      buildResourcePath({ service: "s3", key: "b1" }),
      buildResourceSvcPath("s3"),
      buildSnapshotPath(),
      buildSettingsPath(),
    ]) {
      expect(path).toStartWith("/__dashboard/");
    }
  });

  test("paths round-trip through parseRoute", () => {
    expect(parseRoute(buildOverviewPath())).toEqual({ screen: "overview" });
    expect(parseRoute(buildLogPath("id-1"))).toEqual({
      screen: "log",
      requestId: "id-1",
    });
    const sel = { service: "sns", key: "topic/order created" };
    expect(parseRoute(buildResourcePath(sel))).toEqual({
      screen: "resources",
      sel,
    });
  });
});
