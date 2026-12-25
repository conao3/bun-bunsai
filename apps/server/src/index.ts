import { createBunsaiServers } from "./server.ts";
import { invalidPortMessage, parsePort } from "./cli-args.ts";
import dashboard from "./dashboard/index.html";

const portText = Bun.env.BUNSAI_PORT || "4566";
const port = parsePort(portText);
if (port === undefined) {
  console.error(`error: ${invalidPortMessage("BUNSAI_PORT", portText)}`);
  process.exit(2);
}

const { server } = createBunsaiServers({
  port,
  hostname: Bun.env.BUNSAI_HOST || undefined,
  dashboard,
  hmr: Bun.env.NODE_ENV !== "production",
});

console.log(`bunsai listening on ${server.url}`);
console.log(
  `  AWS gateway:    POST/GET ${server.url} (any signed AWS request)`,
);
console.log(`  Management API: ${server.url}__bunsai/*`);
console.log(`  Dashboard:      ${server.url}__dashboard/`);
