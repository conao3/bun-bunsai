import { expect, test } from "bun:test";
import { join } from "node:path";
import { parseShapeInput } from "../../../apps/server/src/core/codec/parse.ts";
import { startApp } from "../../e2e/harness.ts";

const authorization = (service: string): string =>
  `AWS4-HMAC-SHA256 Credential=test/20260101/us-east-1/${service}/aws4_request, SignedHeaders=host, Signature=x`;

const send = (
  app: ReturnType<typeof startApp>,
  service: string,
  path: string,
  init: RequestInit & { headers?: Record<string, string> } = {},
) =>
  app.gwFetch(`http://bunsai.test${path}`, {
    ...init,
    headers: { authorization: authorization(service), ...init.headers },
  });

const sendDynamo = (operation: string, body: string) =>
  send(startApp(), "dynamodb", "/", {
    method: "POST",
    headers: { "x-amz-target": `DynamoDB_20120810.${operation}` },
    body,
  });

const sendForm = (
  app: ReturnType<typeof startApp>,
  service: string,
  body: string,
) =>
  send(app, service, "/", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });

test("malformed XML is rejected without blocking the server", () => {
  const harness = join(import.meta.dir, "../../e2e/harness.ts");
  const script = `
    const { startApp } = await import(${JSON.stringify(harness)});
    const app = startApp();
    const headers = { authorization: ${JSON.stringify(authorization("s3"))} };
    const url = "http://bunsai.test/bucket";
    await app.gwFetch(url, { method: "PUT", headers });
    const results = [];
    for (const body of ["<Delete><Object>", "<Delete></Object></Delete>", "<Delete", "text"]) {
      const res = await app.gwFetch(url + "?delete", { method: "POST", headers, body });
      results.push([res.status, (await res.text()).includes("<Code>MalformedXML</Code>")]);
    }
    console.log(JSON.stringify(results));
  `;
  const proc = Bun.spawnSync([process.execPath, "-e", script], {
    timeout: 20_000,
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(proc.stderr.toString()).toBe("");
  expect(JSON.parse(proc.stdout.toString())).toEqual(
    Array(4).fill([400, true]),
  );
}, 30_000);

test("DeleteObjects decodes every XML escape in object keys", async () => {
  const app = startApp();
  await send(app, "s3", "/bucket", { method: "PUT" });
  await send(app, "s3", "/bucket/it's%0A%3Ca%3E&b", {
    method: "PUT",
    body: "x",
  });
  const res = await send(app, "s3", "/bucket?delete", {
    method: "POST",
    body: "<?xml version='1.0'?><!-- c --><Delete xmlns='http://s3.amazonaws.com/doc/2006-03-01/'><Object><Key>it&apos;s&#x0A;<![CDATA[<a>&b]]></Key></Object><Quiet>true</Quiet></Delete>",
  });
  expect(res.status).toBe(200);
  expect(await res.text()).not.toContain("<Deleted>");
  const listing = await (await send(app, "s3", "/bucket")).text();
  expect(listing).not.toContain("<Contents>");
});

test("form keys cannot reach Object.prototype", async () => {
  const probe = {} as Record<string, unknown>;
  try {
    for (const service of ["sns", "ec2"]) {
      await sendForm(
        startApp(),
        service,
        "Action=ListTopics&__proto__.polluted=yes&constructor.prototype.polluted=yes",
      );
      expect(probe["polluted"]).toBeUndefined();
    }
  } finally {
    delete (Object.prototype as Record<string, unknown>)["polluted"];
  }
});

test.each(["constructor", "toString", "hasOwnProperty"])(
  "inherited property %s is not an operation",
  async (operation) => {
    const json = await sendDynamo(operation, "{}");
    expect(json.status).toBe(400);
    expect(await json.text()).toContain("InvalidAction");
    const query = await sendForm(startApp(), "iam", `Action=${operation}`);
    expect(query.status).toBe(400);
    expect(await query.text()).toContain("InvalidAction");
  },
);

test.each(["{bad", "[1]", "null", '"x"'])(
  "JSON body %s is rejected with SerializationException",
  async (body) => {
    const json = await sendDynamo("ListTables", body);
    expect(json.status).toBe(400);
    expect(await json.text()).toContain("SerializationException");
    const rest = await send(startApp(), "lambda", "/2015-03-31/functions", {
      method: "POST",
      body,
    });
    expect(rest.status).toBe(400);
    expect(rest.headers.get("x-amzn-errortype")).toBe("SerializationException");
  },
);

test.each([
  ["s3", "/bucket/%zz"],
  ["lambda", "/2015-03-31/functions/%zz"],
])("%s rejects the malformed path %s", async (service, path) => {
  const res = await send(startApp(), service, path);
  expect(res.status).toBe(400);
});

test.each([
  [
    "http://localhost:4566/",
    "AssumeRoleWithWebIdentity&WebIdentityToken=token",
  ],
  ["http://bunsai:4566/", "AssumeRoleWithWebIdentity&WebIdentityToken=token"],
])("an unsigned STS request to %s is routed to sts", async (url, action) => {
  const res = await startApp().gwFetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=utf-8",
      host: new URL(url).host,
    },
    body: `Action=${action}&Version=2011-06-15&RoleArn=arn:aws:iam::000000000000:role/r&RoleSessionName=session`,
  });
  expect(res.status).toBe(200);
  expect(await res.text()).toContain("<AssumeRoleWithWebIdentityResult>");
});

test("state holding 64-bit integers is listed and snapshotted", async () => {
  const app = startApp();
  await send(app, "s3", "/bucket", { method: "PUT" });
  const put = await send(app, "s3", "/bucket?lifecycle", {
    method: "PUT",
    body: "<LifecycleConfiguration><Rule><ID>x</ID><Filter><ObjectSizeGreaterThan>9223372036854775807</ObjectSizeGreaterThan></Filter><Status>Enabled</Status><Expiration><Days>1</Days></Expiration></Rule></LifecycleConfiguration>",
  });
  expect(put.status).toBe(200);
  const resources = await app.uiFetch("/__bunsai/resources?service=s3");
  expect(await resources.text()).toContain('"9223372036854775807"');
  const snapshot = await app.uiFetch("/__bunsai/snapshots", { method: "POST" });
  expect(snapshot.status).toBe(201);
});

test.each(["null", "[]", "{bad", '{"name":5}'])(
  "snapshot body %s is rejected",
  async (body) => {
    const app = startApp();
    const res = await app.uiFetch("/__bunsai/snapshots", {
      method: "POST",
      body,
    });
    expect(res.status).toBe(400);
    const list = await app.uiFetch("/__bunsai/snapshots");
    expect(await list.json()).toEqual([]);
  },
);

test("management writes require a matching or loopback browser origin", async () => {
  const { uiFetch } = startApp();
  const path = "/__bunsai/snapshots";
  const post = (headers: Record<string, string>) =>
    uiFetch(path, { method: "POST", headers });

  for (const origin of [
    "https://foreign.test",
    "http://bunsai.test:8080",
    "null",
    "",
  ]) {
    expect((await post({ origin })).status).toBe(403);
  }
  const list = await uiFetch(path, {
    headers: { origin: "https://foreign.test" },
  });
  expect(await list.json()).toEqual([]);

  expect((await post({})).status).toBe(201);
  expect((await post({ origin: "http://bunsai.test" })).status).toBe(201);
  expect(
    (
      await post({
        origin: "https://public.test",
        "x-forwarded-host": "PUBLIC.test:443",
      })
    ).status,
  ).toBe(201);
  expect((await post({ origin: "http://localhost:5173" })).status).toBe(201);
});

test("XML attribute lookup only returns supplied values for reserved names", () => {
  const attr = (locationName: string) => ({
    shape: "String",
    xmlAttribute: true,
    locationName,
  });
  const parse = (bodyText: string) =>
    parseShapeInput({
      protocol: "rest-xml",
      registry: { shapes: { String: { type: "string" } } },
      shape: {
        type: "structure",
        members: {
          a: attr("__proto__"),
          b: attr("constructor"),
          c: attr("toString"),
        },
      },
      method: "PUT",
      path: "/",
      query: new URLSearchParams(),
      headers: new Headers(),
      bodyText,
      bodyBytes: new TextEncoder().encode(bodyText),
    });
  expect(parse("<root/>")).toEqual({});
  expect(parse('<root __proto__="1" constructor="2" toString="3"/>')).toEqual({
    a: "1",
    b: "2",
    c: "3",
  });
});
