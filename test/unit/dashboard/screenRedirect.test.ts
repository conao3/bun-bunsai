import { expect, test } from "bun:test";
import {
  buildLogPath,
  buildOverviewPath,
  buildResourcePath,
  buildResourceSvcPath,
  buildSettingsPath,
  buildSnapshotPath,
} from "../../../apps/dashboard/src/router.ts";
import { createBunsaiApp } from "../../../apps/server/src/server.ts";

const app = createBunsaiApp();
const origin = "http://bunsai.test";

test("screen path without the prefix redirects to that screen", async () => {
  for (const path of [
    buildOverviewPath(),
    buildLogPath(null),
    buildLogPath("id-1"),
    buildResourcePath(null),
    buildResourcePath({ service: "sns", key: "topic/order created" }),
    buildResourceSvcPath("s3"),
    buildSnapshotPath(),
    buildSettingsPath(),
  ]) {
    const res = await app.unifiedFetch(
      new Request(`${origin}${path.replace("/__dashboard", "")}`),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${origin}${path}`);
  }
});

test("path that only starts with a screen name redirects to /__dashboard/", async () => {
  const res = await app.unifiedFetch(new Request(`${origin}/logs`));
  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toBe(`${origin}/__dashboard/`);
});
