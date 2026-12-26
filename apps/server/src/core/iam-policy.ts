import type { Identity } from "./sigv4.ts";

type Row = {
  UserName?: string;
  GroupName?: string;
  PolicyDocument?: string;
  PolicyArn?: string;
};

function identityPolicies({ iam, name }: Identity) {
  const rows = iam.list<Row>();
  const owners = new Set(["user/" + name]);
  for (const { key, value } of rows) {
    if (key.startsWith("groupmember/") && value.UserName === name)
      owners.add("group/" + value.GroupName);
  }
  const policies = new Set<string>();
  for (const { key, value } of rows) {
    const match = /^(user|group)(policy|attachment)\/([^/]+)\//.exec(key);
    if (!match || !owners.has(match[1] + "/" + match[3])) continue;
    if (match[2] === "policy") {
      if (value.PolicyDocument) policies.add(value.PolicyDocument);
      continue;
    }
    const arn = value.PolicyArn;
    const policy = iam.get<{
      DefaultVersionId: string;
      PolicyDocument: string;
    }>("policy/" + arn);
    if (!policy) continue;
    const version = iam.get<{ Document: string }>(
      `policyversion/${arn}/${policy.DefaultVersionId}`,
    );
    const document =
      version?.Document ??
      (policy.DefaultVersionId === "v1" ? policy.PolicyDocument : undefined);
    if (document) policies.add(document);
  }
  return policies;
}

const array = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);

// Backtrack only to the most recent star, avoiding regex expansion of policy input.
function matches(pattern: string, value: string) {
  let p = 0,
    i = 0,
    star = -1,
    retry = 0;
  while (i < value.length) {
    if (pattern[p] === "*") {
      star = p++;
      retry = i;
    } else if (pattern[p] === "?" || pattern[p] === value[i]) {
      p++;
      i++;
    } else if (star !== -1) {
      p = star + 1;
      i = ++retry;
    } else return false;
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}

function principalMatches(principal: unknown, arn: string, deny: boolean) {
  const aws =
    typeof principal === "object" && principal !== null
      ? (principal as { AWS?: unknown }).AWS
      : principal;
  // An account principal denies its users, but only delegates grants to IAM.
  const account = arn.split(":")[4];
  return array(aws).some(
    (p) =>
      p === "*" ||
      p === arn ||
      (deny && (p === account || p === `arn:aws:iam::${account}:root`)),
  );
}

export type Permission = { action: string; resource: string; policy?: string };

function evaluate(
  document: string,
  identity: Identity,
  { action, resource }: Permission,
  resourceBased: boolean,
) {
  let statements: unknown[];
  try {
    statements = array(JSON.parse(document).Statement);
  } catch {
    return "Deny";
  }
  let allowed = false;
  for (const raw of statements) {
    if (!raw || typeof raw !== "object") return "Deny";
    const s = raw as Record<string, unknown>;
    const deny = s.Effect === "Deny";
    if (!deny && s.Effect !== "Allow") return "Deny";
    // Unsupported conditions cannot grant access or cancel a denial.
    if (s.Condition !== undefined && !deny) continue;
    if (
      s.Principal !== undefined &&
      !principalMatches(s.Principal, identity.arn, deny)
    )
      continue;
    if (resourceBased && s.Principal === undefined && !deny) continue;
    if (!s.Action || !s.Resource || s.NotPrincipal !== undefined) {
      if (deny) return "Deny";
      continue;
    }
    if (
      !array(s.Action).some(
        (a) =>
          typeof a === "string" &&
          matches(a.toLowerCase(), action.toLowerCase()),
      )
    )
      continue;
    if (
      !array(s.Resource).some(
        (r) => typeof r === "string" && matches(r, resource),
      )
    )
      continue;
    if (deny) return "Deny";
    allowed = true;
  }
  return allowed ? "Allow" : undefined;
}

export function permitted(identity: Identity, permissions: Permission[]) {
  const documents = identityPolicies(identity);
  return (
    permissions.length > 0 &&
    permissions.every((permission) => {
      const decision =
        permission.policy === undefined
          ? undefined
          : evaluate(permission.policy, identity, permission, true);
      if (decision === "Deny") return false;
      let allowed = decision === "Allow";
      for (const document of documents) {
        const effect = evaluate(document, identity, permission, false);
        if (effect === "Deny") return false;
        if (effect === "Allow") allowed = true;
      }
      return allowed;
    })
  );
}
