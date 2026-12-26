import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "./harness.ts";
import {
  LambdaClient,
  CreateFunctionCommand,
  InvokeCommand,
} from "@aws-sdk/client-lambda";
import {
  findAdapter,
  probeAdapter,
} from "../../apps/server/src/services/lambda/runtime/registry.ts";

const { endpoint, requestHandler } = startApp();
const region = "us-east-1";
const credentials = { accessKeyId: "test", secretAccessKey: "test" } as const;
const lambda = new LambdaClient({
  endpoint,
  region,
  credentials,
  requestHandler,
});

const adapter = findAdapter("java21");
const canBuild = Bun.which("javac") !== null && Bun.which("zip") !== null;
const available =
  canBuild && adapter !== undefined && (await probeAdapter(adapter)).ok;

const HANDLER_SOURCE = `package example;
import java.util.LinkedHashMap;
import java.util.Map;
public class Handler {
  public Object handleRequest(Object event, Object context) {
    Map<String, Object> out = new LinkedHashMap<>();
    out.put("statusCode", 200);
    out.put("ok", true);
    return out;
  }
}
`;

test.skipIf(!available)(
  "Java handler invokes end-to-end",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "bunsai-java-build-"));
    const srcDir = join(dir, "src/example");
    Bun.spawnSync(["mkdir", "-p", srcDir]);
    writeFileSync(join(srcDir, "Handler.java"), HANDLER_SOURCE);
    const stage = join(dir, "stage");
    Bun.spawnSync(["mkdir", "-p", stage]);
    const javac = Bun.spawnSync([
      "javac",
      "-d",
      stage,
      join(srcDir, "Handler.java"),
    ]);
    expect(javac.exitCode, javac.stderr.toString()).toBe(0);
    const zipResult = Bun.spawnSync(["zip", "-q", "-r", "../fn.zip", "."], {
      cwd: stage,
    });
    expect(zipResult.exitCode, zipResult.stderr.toString()).toBe(0);
    const zipBytes = new Uint8Array(readFileSync(join(dir, "fn.zip")));
    await lambda.send(
      new CreateFunctionCommand({
        FunctionName: "java-fn",
        Runtime: "java21",
        Role: "arn:aws:iam::000000000000:role/r",
        Handler: "example.Handler::handleRequest",
        // The JVM compiles Harness.java on startup as part of the invocation.
        Timeout: 60,
        Code: { ZipFile: zipBytes },
      }),
    );

    const inv = await lambda.send(
      new InvokeCommand({
        FunctionName: "java-fn",
        Payload: new TextEncoder().encode(JSON.stringify({})),
      }),
    );
    const payloadText = new TextDecoder().decode(inv.Payload);
    expect(inv.StatusCode).toBe(200);
    expect(inv.FunctionError, payloadText).toBeUndefined();
    const payload = JSON.parse(payloadText);
    expect(payload.statusCode).toBe(200);
    expect(payload.ok).toBe(true);
  },
  90_000,
);
