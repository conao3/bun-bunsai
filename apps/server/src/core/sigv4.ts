import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { scopedStore, type StateStore } from "./state.ts";
import type { RouteResult } from "./router.ts";
import type { ScopedStore } from "./types.ts";

export type Identity = { iam: ScopedStore; name: string; arn: string };
type AccessKey = { UserName: string; Status: string; SecretAccessKey: string };

const hash = (data: string | Uint8Array) =>
  createHash("sha256").update(data).digest("hex");
const sign = (key: string | Buffer, data: string) =>
  createHmac("sha256", key).update(data).digest();
const escape = (s: string) =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );

function canonicalQuery(query: URLSearchParams, presigned: boolean) {
  return [...query]
    .filter(([key]) => !presigned || key !== "X-Amz-Signature")
    .map(([k, v]) => [escape(k), escape(v)])
    .sort(([a, x], [b, y]) =>
      a === b ? (x < y ? -1 : x > y ? 1 : 0) : a < b ? -1 : 1,
    )
    .map(([k, v]) => k + "=" + v)
    .join("&");
}

function validTime(date: string, expiry: string | null) {
  const iso = date.replace(
    /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/,
    "$1-$2-$3T$4:$5:$6Z",
  );
  const time = Date.parse(iso);
  if (
    !Number.isFinite(time) ||
    new Date(time).toISOString() !== iso.replace("Z", ".000Z")
  )
    return false;
  const age = (Date.now() - time) / 1000;
  if (age < -900) return false;
  return expiry === null
    ? age <= 900
    : /^\d+$/.test(expiry) && Number(expiry) <= 604800 && age < Number(expiry);
}

export function authenticate(
  req: Request,
  url: URL,
  body: Uint8Array,
  route: RouteResult,
  store: StateStore,
): Identity | undefined {
  const { headers } = req;
  const q = url.searchParams;
  const presigned = q.has("X-Amz-Credential");
  const auth = headers.get("authorization");
  let credential, signed, signature, date;
  if (presigned) {
    if (auth || q.get("X-Amz-Algorithm") !== "AWS4-HMAC-SHA256") return;
    for (const name of [
      "Algorithm",
      "Credential",
      "SignedHeaders",
      "Signature",
      "Date",
      "Expires",
    ])
      if (q.getAll("X-Amz-" + name).length !== 1) return;
    credential = q.get("X-Amz-Credential")!;
    signed = q.get("X-Amz-SignedHeaders")!;
    signature = q.get("X-Amz-Signature")!;
    date = q.get("X-Amz-Date")!;
  } else {
    const match = auth?.match(
      /^AWS4-HMAC-SHA256 Credential=([^, ]+),\s*SignedHeaders=([^, ]+),\s*Signature=([a-f0-9]{64})$/,
    );
    if (!match) return;
    [, credential, signed, signature] = match;
    date = headers.get("x-amz-date") ?? "";
  }
  if (
    !/^[a-f0-9]{64}$/.test(signature) ||
    !/^\d{8}T\d{6}Z$/.test(date) ||
    !validTime(date, presigned ? q.get("X-Amz-Expires") : null)
  )
    return;
  const [id, day, region, service, end, ...extra] = credential.split("/");
  if (
    !id ||
    day !== date.slice(0, 8) ||
    region !== route.region ||
    service !== route.service ||
    end !== "aws4_request" ||
    extra.length
  )
    return;
  // IAM users are global. The IAM SDK signs global requests in us-east-1.
  let iam = scopedStore(store, {
    account: route.account,
    region,
    service: "iam",
  });
  if (region !== "us-east-1" && !iam.get("accesskey/" + id))
    iam = scopedStore(store, {
      account: route.account,
      region: "us-east-1",
      service: "iam",
    });
  const key = iam.get<AccessKey>("accesskey/" + id);
  if (key?.Status !== "Active" || !key.SecretAccessKey) return;
  const user = iam.get<{ Arn: string }>("user/" + key.UserName);
  if (!user?.Arn) return;

  const names = signed.split(";");
  if (!names.includes("host") || (!presigned && !names.includes("x-amz-date")))
    return;
  for (const name of headers.keys()) {
    if (
      name.startsWith("x-amz-") &&
      name !== "x-amz-content-sha256" &&
      !names.includes(name)
    )
      return;
  }
  const lines: string[] = [];
  for (const [index, name] of names.entries()) {
    if (!/^[a-z0-9-]+$/.test(name) || (index > 0 && name <= names[index - 1]))
      return;
    const value = headers.get(name) ?? (name === "host" ? url.host : null);
    if (value === null) return;
    lines.push(name + ":" + value.trim().replace(/\s+/g, " "));
  }
  const digest =
    headers.get("x-amz-content-sha256") ?? q.get("X-Amz-Content-Sha256");
  const unsigned =
    digest === "UNSIGNED-PAYLOAD" ||
    (digest === null && presigned && service === "s3");
  if (unsigned && service !== "s3") return;
  const payload = unsigned ? "UNSIGNED-PAYLOAD" : hash(body);
  if (digest !== null && digest !== payload) return;
  const path =
    service === "s3"
      ? url.pathname
      : escape(url.pathname.replace(/\/{2,}/g, "/")).replaceAll("%2F", "/");
  const canonical = [
    req.method,
    path,
    canonicalQuery(q, presigned),
    lines.join("\n") + "\n",
    signed,
    payload,
  ].join("\n");
  const scope = [day, region, service, end];
  const signingKey = scope.reduce<Buffer>(
    (k, v) => sign(k, v),
    Buffer.from("AWS4" + key.SecretAccessKey),
  );
  const expected = sign(
    signingKey,
    ["AWS4-HMAC-SHA256", date, scope.join("/"), hash(canonical)].join("\n"),
  );
  if (timingSafeEqual(expected, Buffer.from(signature, "hex")))
    return { iam, name: key.UserName, arn: user.Arn };
}
