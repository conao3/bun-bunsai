#!/usr/bin/env bun
import { parseCliArgs, usage } from "./cli-args.ts";

const command = parseCliArgs(Bun.argv.slice(2));

if (command.kind === "help") {
  console.log(usage);
  process.exit(0);
}

if (command.kind === "version") {
  const pkg = (await import("../package.json")) as { version?: string };
  console.log(pkg.version ?? "unknown");
  process.exit(0);
}

if (command.kind === "error") {
  console.error(`error: ${command.message}\n\n${usage}`);
  process.exit(2);
}

if (command.port !== undefined) Bun.env.BUNSAI_PORT = command.port;
if (command.host !== undefined) Bun.env.BUNSAI_HOST = command.host;
if (Bun.env.NODE_ENV === undefined) Bun.env.NODE_ENV = "production";

await import("./index.ts");
