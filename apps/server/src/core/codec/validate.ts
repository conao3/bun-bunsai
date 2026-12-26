import type {
  Protocol,
  Shape,
  ShapeRegistry,
  StructureShape,
} from "../types.ts";

export type ValidationError = {
  code: string;
  message: string;
  statusCode: number;
  senderFault: boolean;
  member?: string;
};

const missingFor = (protocol: Protocol, member: string): ValidationError => {
  switch (protocol) {
    case "query":
    case "ec2":
    case "rest-xml":
      return {
        code: "MissingParameter",
        message: `The required parameter ${member} is missing.`,
        statusCode: 400,
        senderFault: true,
        member,
      };
    case "json":
    case "rest-json":
      return {
        code: "ValidationException",
        message: `1 validation error detected: Value null at '${member}' failed to satisfy constraint: Member must not be null`,
        statusCode: 400,
        senderFault: true,
        member,
      };
  }
};

const constraintFor = (
  protocol: Protocol,
  member: string,
  detail: string,
): ValidationError => {
  switch (protocol) {
    case "query":
    case "ec2":
    case "rest-xml":
      return {
        code: "InvalidParameterValue",
        message: `Value for parameter ${member} is invalid: ${detail}`,
        statusCode: 400,
        senderFault: true,
        member,
      };
    case "json":
    case "rest-json":
      return {
        code: "ValidationException",
        message: `1 validation error detected: Value at '${member}' failed to satisfy constraint: ${detail}`,
        statusCode: 400,
        senderFault: true,
        member,
      };
  }
};

const patterns = new Map<string, RegExp | null>();

const matchesPattern = (pattern: string, value: string): boolean => {
  let regex = patterns.get(pattern);
  if (regex === undefined) {
    // Botocore includes Java regular expressions outside ECMAScript syntax.
    const source = pattern
      .replaceAll("\\\\P{", "\\P{")
      .replaceAll("\\\\p{", "\\p{")
      .replaceAll("\\_", "_")
      .replaceAll("\\\\S", "\\S")
      .replaceAll("\\p{all}", "\\s\\S")
      .replaceAll("\\p{XDigit}", "[0-9a-fA-F]")
      .replaceAll("\\p{Print}", "[ -~]")
      .replaceAll("\\p{Graph}", "!-~")
      .replaceAll("\\p{IsWhitespace}", "\\s")
      .replaceAll("\\\\d", "\\d")
      .replaceAll("\\\\+", "\\+")
      .replaceAll("(?i)", "")
      .replaceAll("(?s)", "")
      .replaceAll("[\\/]?+", "[\\/]?")
      .replaceAll("\\p{Z}-_", "\\p{Z}\\-_")
      // Customer metadata patterns put the end anchor before the bounds.
      .replace(/\*\)\$(\{\d+,\d+\})$/, "$1)$");
    const flags =
      (pattern.includes("(?i)") ? "i" : "") +
      (pattern.includes("(?s)") ? "s" : "");
    try {
      regex = new RegExp(`^(?:${source})$`, flags + "u");
    } catch {
      try {
        regex = new RegExp(`^(?:${source})$`, flags);
      } catch {
        regex = null;
      }
    }
    patterns.set(pattern, regex);
  }
  return regex?.test(value) ?? true;
};

const isNonNull = (value: unknown): boolean =>
  value !== undefined && value !== null;

const validateShapeValue = (
  protocol: Protocol,
  registry: ShapeRegistry,
  path: string,
  shape: Shape,
  value: unknown,
): ValidationError | undefined => {
  if (shape.type === "structure") {
    if (typeof value !== "object" || value === null || Array.isArray(value))
      return undefined;
    const obj = value as Record<string, unknown>;
    for (const req of shape.required ?? []) {
      if (shape.members[req] === undefined) continue;
      if (!Object.hasOwn(obj, req) || !isNonNull(obj[req]))
        return missingFor(protocol, `${path}.${req}`);
    }
    for (const [name, member] of Object.entries(shape.members)) {
      const child = obj[name];
      if (!isNonNull(child)) continue;
      const childShape = registry.shapes[member.shape];
      if (childShape === undefined) continue;
      const err = validateShapeValue(
        protocol,
        registry,
        `${path}.${name}`,
        childShape,
        child,
      );
      if (err !== undefined) return err;
    }
    return undefined;
  }

  if (shape.type === "list") {
    if (!Array.isArray(value)) return undefined;
    const itemShape = registry.shapes[shape.member.shape];
    if (itemShape === undefined) return undefined;
    for (let i = 0; i < value.length; i++) {
      if (!isNonNull(value[i])) continue;
      const err = validateShapeValue(
        protocol,
        registry,
        `${path}[${i}]`,
        itemShape,
        value[i],
      );
      if (err !== undefined) return err;
    }
    return undefined;
  }

  if (shape.type === "map") {
    const keyShape = registry.shapes[shape.key.shape];
    const valueShape = registry.shapes[shape.value.shape];
    for (const [key, item] of Object.entries(value ?? {})) {
      const entry = `${path}[${key}]`;
      const err =
        (keyShape &&
          validateShapeValue(protocol, registry, entry, keyShape, key)) ??
        (valueShape && isNonNull(item)
          ? validateShapeValue(protocol, registry, entry, valueShape, item)
          : undefined);
      if (err) return err;
    }
    return undefined;
  }

  if (shape.type === "string") {
    if (typeof value !== "string")
      return constraintFor(protocol, path, "Member must be a string");
    if (shape.min !== undefined || shape.max !== undefined) {
      // Count Unicode code points without allocating an array for large inputs.
      let size = 0;
      for (const _ of value) {
        size++;
        if (shape.max !== undefined && size > shape.max) break;
      }
      if (shape.min !== undefined && size < shape.min)
        return constraintFor(
          protocol,
          path,
          `Member must have length greater than or equal to ${shape.min}`,
        );
      if (shape.max !== undefined && size > shape.max)
        return constraintFor(
          protocol,
          path,
          `Member must have length less than or equal to ${shape.max}`,
        );
    }
    if (shape.pattern !== undefined && !matchesPattern(shape.pattern, value))
      return constraintFor(
        protocol,
        path,
        `Member must satisfy regular expression pattern: ${shape.pattern}`,
      );
    if (shape.enum !== undefined && !shape.enum.includes(value)) {
      return constraintFor(
        protocol,
        path,
        `Member must satisfy enum value set: [${shape.enum.join(", ")}]`,
      );
    }
    return undefined;
  }

  if (
    shape.type === "integer" ||
    shape.type === "long" ||
    shape.type === "float" ||
    shape.type === "double"
  ) {
    if (
      typeof value !== "bigint" &&
      (typeof value !== "number" || !Number.isFinite(value))
    ) {
      if (shape.min !== undefined || shape.max !== undefined)
        return constraintFor(protocol, path, "Member must be a finite number");
      return undefined;
    }
    if (shape.min !== undefined && value < shape.min) {
      return constraintFor(
        protocol,
        path,
        `Member must have value greater than or equal to ${shape.min}`,
      );
    }
    if (shape.max !== undefined && value > shape.max) {
      return constraintFor(
        protocol,
        path,
        `Member must have value less than or equal to ${shape.max}`,
      );
    }
    return undefined;
  }

  return undefined;
};

const validateRequiredInput = (
  protocol: Protocol,
  shape: Shape | undefined,
  input: Record<string, unknown>,
): ValidationError | undefined => {
  if (shape === undefined || shape.type !== "structure") return undefined;
  const structure: StructureShape = shape;
  for (const member of structure.required ?? []) {
    if (structure.members[member] === undefined) continue;
    if (!Object.hasOwn(input, member) || !isNonNull(input[member]))
      return missingFor(protocol, member);
  }
  return undefined;
};

export const validateInput = (
  protocol: Protocol,
  registry: ShapeRegistry | undefined,
  shape: Shape | undefined,
  input: Record<string, unknown>,
): ValidationError | undefined => {
  const reqErr = validateRequiredInput(protocol, shape, input);
  if (reqErr !== undefined) return reqErr;
  if (
    registry === undefined ||
    shape === undefined ||
    shape.type !== "structure"
  )
    return undefined;
  for (const [memberName, member] of Object.entries(shape.members)) {
    const value = input[memberName];
    if (!isNonNull(value)) continue;
    const memberShape = registry.shapes[member.shape];
    if (memberShape === undefined) continue;
    const err = validateShapeValue(
      protocol,
      registry,
      memberName,
      memberShape,
      value,
    );
    if (err !== undefined) return err;
  }
  return undefined;
};
