import { expect, test } from "bun:test";
import { validateInput } from "../../../apps/server/src/core/codec/validate.ts";
import type {
  ShapeRegistry,
  StructureShape,
} from "../../../apps/server/src/core/types.ts";

const registry: ShapeRegistry = {
  shapes: {
    Text: { type: "string", min: 2, max: 3 },
    Key: { type: "string", pattern: "[a-z]+" },
    Count: { type: "integer", min: 0, max: 2 },
    Row: {
      type: "structure",
      required: ["Title"],
      members: { Title: { shape: "Text" }, Count: { shape: "Count" } },
    },
    Rows: { type: "list", member: { shape: "Row" } },
    Table: { type: "map", key: { shape: "Key" }, value: { shape: "Rows" } },
  },
};
const shape: StructureShape = {
  type: "structure",
  required: ["Table"],
  members: { Table: { shape: "Table" } },
};

test("validation descends into map keys, values, lists and required structure members", () => {
  const check = (Table: unknown) =>
    validateInput("json", registry, shape, { Table });
  expect(
    check({
      name: [
        { Title: "😀😀", Count: 0 },
        { Title: "abc", Count: 2 },
      ],
    }),
  ).toBeUndefined();
  expect(check({ Bad1: [] })).toMatchObject({
    code: "ValidationException",
    member: "Table[Bad1]",
  });
  for (const Title of [undefined, null, "", "😀", "abcd"]) {
    expect(check({ name: [{ Title }] })).toMatchObject({
      code: "ValidationException",
      member: "Table[name][0].Title",
      statusCode: 400,
    });
  }
  for (const Count of [-1, 3, NaN, Infinity, "2"]) {
    expect(check({ name: [{ Title: "ab", Count }] })).toMatchObject({
      member: "Table[name][0].Count",
    });
  }
  expect(check({ constructor: [{}] })).toMatchObject({
    member: "Table[constructor][0].Title",
  });
});
test("XML protocols distinguish required parameters from invalid values", () => {
  for (const protocol of ["rest-xml", "query", "ec2"] as const) {
    expect(validateInput(protocol, registry, shape, {})).toMatchObject({
      code: "MissingParameter",
      member: "Table",
    });
    expect(
      validateInput(protocol, registry, shape, {
        Table: { key: [{ Title: "abcd" }] },
      }),
    ).toMatchObject({
      code: "InvalidParameterValue",
      statusCode: 400,
      senderFault: true,
    });
  }
});
test("unsupported model regex syntax never produces an internal error", () => {
  const custom: ShapeRegistry = {
    shapes: { Table: { type: "string", pattern: "[" } },
  };
  expect(
    validateInput("rest-json", custom, shape, { Table: "value" }),
  ).toBeUndefined();
});

test("botocore patterns support Unicode classes and inline flags", () => {
  for (const [pattern, valid, invalid] of [
    ["^(?i)(true|false)$", "TRUE", "true!"],
    ["(?s).+", "a\nb", ""],
    ["[\\p{L}\\p{Z}\\p{N}]+", "文 25", "a-1"],
    ["\\p{XDigit}{4}", "012F", "012G"],
    ["([\\p{L}]*)${1,3}", "abc", "abcd"],
  ]) {
    const custom: ShapeRegistry = {
      shapes: { Table: { type: "string", pattern } },
    };
    expect(
      validateInput("rest-json", custom, shape, { Table: valid }),
    ).toBeUndefined();
    expect(
      validateInput("rest-json", custom, shape, { Table: invalid })?.code,
    ).toBe("ValidationException");
  }
});
