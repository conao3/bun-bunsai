import { expect, test } from "bun:test";
import { join } from "node:path";
import { parseCliArgs } from "../../../apps/server/src/cli-args.ts";
import { createBunsaiServers } from "../../../apps/server/src/server.ts";

const server = join(import.meta.dir, "../../../apps/server/src");

test("listen options accept separate and inline values", () => {
  expect(parseCliArgs([])).toEqual({ kind: "serve" });
  expect(parseCliArgs(["--port", "0"])).toEqual({ kind: "serve", port: "0" });
  expect(parseCliArgs(["--port=4599", "--host=127.0.0.1"])).toEqual({
    kind: "serve",
    port: "4599",
    host: "127.0.0.1",
  });
});

test("help and version have short forms", () => {
  expect(parseCliArgs(["-h"]).kind).toBe("help");
  expect(parseCliArgs(["-v"]).kind).toBe("version");
});

test.each([
  [["--port"]],
  [["--port="]],
  [["--port", "--host"]],
  [["--port", "abc"]],
  [["--port", "-1"]],
  [["--port", "12.5"]],
  [["--port", "65536"]],
  [["--host"]],
  [["--bogus"]],
  [["4566"]],
])("%j is an error", (args) => {
  expect(parseCliArgs(args).kind).toBe("error");
});

test("invalid listen settings exit with a message", () => {
  const run = (file: string, args: string[], port?: string) =>
    Bun.spawnSync([process.execPath, join(server, file), ...args], {
      env: { ...process.env, ...(port !== undefined && { BUNSAI_PORT: port }) },
      timeout: 10_000,
      stdout: "pipe",
      stderr: "pipe",
    });
  const flag = run("cli.ts", ["--port", "abc"]);
  expect(flag.exitCode).toBe(2);
  expect(flag.stderr.toString()).toContain("--port must be an integer");
  const env = run("index.ts", [], "abc");
  expect(env.exitCode).toBe(2);
  expect(env.stderr.toString()).toContain("BUNSAI_PORT must be an integer");
}, 25_000);

test("the server defaults to loopback and reports the bound port", async () => {
  const { server: bound } = createBunsaiServers({ port: 0 });
  try {
    expect(bound.hostname).toBe("127.0.0.1");
    const res = await fetch(`http://127.0.0.1:${bound.port}/__bunsai/meta`);
    expect(((await res.json()) as { gatewayPort: number }).gatewayPort).toBe(
      bound.port!,
    );
  } finally {
    await bound.stop(true);
  }
});

test("an explicit hostname allows listening on all IPv4 interfaces", async () => {
  const { server: bound } = createBunsaiServers({
    port: 0,
    hostname: "0.0.0.0",
  });
  try {
    expect(bound.hostname).toBe("0.0.0.0");
  } finally {
    await bound.stop(true);
  }
});
