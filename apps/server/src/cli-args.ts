export const usage = `bunsai - local AWS emulator

Usage: bunsai [options]

Options:
  --port <n>       listen port for AWS gateway + dashboard (default 4566, env BUNSAI_PORT)
  --host <name>    listen hostname or address (default all interfaces, env BUNSAI_HOST)
  -v, --version    print version and exit
  -h, --help       show this help
`;

export type CliCommand =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "serve"; port?: string; host?: string }
  | { kind: "error"; message: string };

export const parsePort = (value: string): number | undefined => {
  if (!/^\d{1,5}$/.test(value)) return undefined;
  const port = Number(value);
  return port <= 65535 ? port : undefined;
};

export const invalidPortMessage = (source: string, value: string): string =>
  `${source} must be an integer between 0 and 65535, got "${value}"`;

export const parseCliArgs = (args: readonly string[]): CliCommand => {
  if (args.includes("--help") || args.includes("-h")) return { kind: "help" };
  if (args.includes("--version") || args.includes("-v"))
    return { kind: "version" };

  const values: { port?: string; host?: string } = {};
  for (let i = 0; i < args.length; i += 1) {
    const [flag, ...inline] = args[i].split("=");
    if (flag !== "--port" && flag !== "--host")
      return { kind: "error", message: `unknown argument "${args[i]}"` };
    const value = inline.length > 0 ? inline.join("=") : args[(i += 1)];
    if (value === undefined || value === "" || value.startsWith("--"))
      return { kind: "error", message: `${flag} requires a value` };
    if (flag === "--port" && parsePort(value) === undefined)
      return { kind: "error", message: invalidPortMessage(flag, value) };
    values[flag === "--port" ? "port" : "host"] = value;
  }
  return { kind: "serve", ...values };
};
