import { expect, test } from "bun:test";
import { permitted } from "../../../apps/server/src/core/iam-policy.ts";
import {
  createStateStore,
  scopedStore,
} from "../../../apps/server/src/core/state.ts";

const resource = "arn:aws:s3:::photos/2026/a.png";
const read = { action: "s3:GetObject", resource };
const grant = { Action: "*", Resource: "*", Effect: "Allow" };
function principal() {
  const iam = scopedStore(createStateStore(), {
    service: "iam",
    account: "000000000000",
    region: "us-east-1",
  });
  return { iam, name: "sam", arn: "arn:aws:iam::000000000000:user/sam" };
}

test("empty, unrelated and conditional policies cannot grant access", () => {
  const user = principal();
  expect(permitted(user, [read])).toBe(false);
  user.iam.set("userpolicy/sammy/admin", {
    PolicyDocument: JSON.stringify({ Statement: grant }),
  });
  user.iam.set("userpolicy/sam/limited", {
    PolicyDocument: JSON.stringify({
      Statement: {
        ...grant,
        Condition: { Bool: { "aws:SecureTransport": "true" } },
      },
    }),
  });
  expect(permitted(user, [read])).toBe(false);
  expect(
    permitted(user, [
      { ...read, policy: JSON.stringify({ Statement: grant }) },
    ]),
  ).toBe(false);
});

test("managed policies require all resources and treat regex characters literally", () => {
  const user = principal();
  const PolicyArn = "arn:aws:iam::000000000000:policy/read";
  user.iam.set("userattachment/sam/" + PolicyArn, { PolicyArn });
  user.iam.set("policy/" + PolicyArn, {
    DefaultVersionId: "v1",
    PolicyDocument: JSON.stringify({
      Statement: {
        ...grant,
        Action: ["s3:List*", "s3:g*t?bject"],
        Resource: ["arn:aws:s3:::photos/*/?.png"],
      },
    }),
  });
  expect(permitted(user, [read])).toBe(true);
  expect(
    permitted(user, [read, { ...read, resource: resource.replace(".", "+") }]),
  ).toBe(false);
  expect(
    permitted(user, [
      read,
      { ...read, resource: resource.replace("photos", "other") },
    ]),
  ).toBe(false);
  expect(permitted(user, [{ ...read, policy: "invalid" }])).toBe(false);
  user.iam.delete("userattachment/sam/" + PolicyArn);
  expect(permitted(user, [read])).toBe(false);
});

test("group inline deny overrides a matching resource grant until removed", () => {
  const user = principal();
  user.iam.set("groupmember/staff/sam", {
    UserName: "sam",
    GroupName: "staff",
  });
  user.iam.set("grouppolicy/staff/deny", {
    PolicyDocument: JSON.stringify({ Statement: { ...grant, Effect: "Deny" } }),
  });
  const request = {
    ...read,
    policy: JSON.stringify({
      Statement: { ...grant, Principal: { AWS: user.arn } },
    }),
  };
  expect(permitted(user, [request])).toBe(false);
  user.iam.delete("groupmember/staff/sam");
  expect(permitted(user, [request])).toBe(true);
});

test("account principals deny their users without granting them access", () => {
  const user = principal();
  const request = (AWS: string, Effect: string) => ({
    ...read,
    policy: JSON.stringify({
      Statement: { ...grant, Effect, Principal: { AWS } },
    }),
  });
  const accounts = ["000000000000", "arn:aws:iam::000000000000:root"];
  for (const account of accounts)
    expect(permitted(user, [request(account, "Allow")])).toBe(false);
  user.iam.set("userpolicy/sam/all", {
    PolicyDocument: JSON.stringify({ Statement: grant }),
  });
  for (const account of accounts)
    expect(permitted(user, [request(account, "Deny")])).toBe(false);
  for (const account of ["111111111111", "arn:aws:iam::111111111111:root"])
    expect(permitted(user, [request(account, "Deny")])).toBe(true);
});
