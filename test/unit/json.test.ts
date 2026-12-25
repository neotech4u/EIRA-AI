import test from "node:test";
import assert from "node:assert/strict";
import {
  extractJson,
  stripSchemaForGemini,
  validateSchema,
  type JsonSchema,
} from "../../src/ai/json";

test("extractJson parses plain JSON", () => {
  assert.deepEqual(extractJson('{"a": 1}'), { a: 1 });
});

test("extractJson unwraps a fenced code block", () => {
  assert.deepEqual(
    extractJson('Here you go:\n```json\n{"title": "Paper", "tags": ["ml"]}\n```\nThanks!'),
    { title: "Paper", tags: ["ml"] },
  );
});

test("extractJson finds JSON embedded in prose", () => {
  assert.deepEqual(extractJson('Result: {"confidence": 0.8} (done)'), {
    confidence: 0.8,
  });
});

test("extractJson parses top-level arrays", () => {
  assert.deepEqual(extractJson("queries: [1, 2, 3]"), [1, 2, 3]);
});

test("extractJson gives a helpful error for empty and invalid input", () => {
  assert.throws(() => extractJson("   "), /empty response/i);
  assert.throws(() => extractJson("not json at all"), /valid JSON/i);
});

const paperSchema: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["title", "confidence", "tags"],
  properties: {
    title: { type: "string" },
    confidence: { type: "number" },
    tags: { type: "array", items: { type: "string" }, maxItems: 3 },
    collectionPath: { type: ["string", "null"] },
  },
} as JsonSchema;

test("validateSchema accepts a conforming object", () => {
  const errors = validateSchema(
    { title: "X", confidence: 0.9, tags: ["a", "b"], collectionPath: null },
    paperSchema,
  );
  assert.deepEqual(errors, []);
});

test("validateSchema reports missing, mistyped and extra fields", () => {
  const errors = validateSchema(
    { confidence: "high", tags: ["a", 3], extra: true },
    paperSchema,
  );
  assert.ok(errors.some((e) => e.includes("$.title: is required")));
  assert.ok(errors.some((e) => e.includes("$.confidence: expected number")));
  assert.ok(errors.some((e) => e.includes("$.tags[1]: expected string")));
  assert.ok(errors.some((e) => e.includes("$.extra: is not allowed")));
});

test("validateSchema supports anyOf and const", () => {
  const schema: JsonSchema = {
    type: "object",
    properties: {
      kind: { const: "tag" },
      value: {
        anyOf: [
          { type: "string", enum: ["a", "b"] },
          { type: "object", required: ["x"], properties: { x: { type: "integer" } } },
        ],
      },
    },
  };
  assert.deepEqual(validateSchema({ kind: "tag", value: "a" }, schema), []);
  assert.deepEqual(validateSchema({ kind: "tag", value: { x: 2 } }, schema), []);
  assert.ok(validateSchema({ kind: "nope", value: "a" }, schema).length > 0);
  assert.ok(validateSchema({ kind: "tag", value: 5 }, schema).length > 0);
});

test("stripSchemaForGemini removes unsupported keywords and flattens null unions", () => {
  const schema: JsonSchema = {
    type: "object",
    additionalProperties: false,
    required: ["path"],
    properties: {
      path: { type: ["string", "null"], description: "Collection path" },
      tags: {
        type: "array",
        items: { type: "string", enum: ["a", "b"] },
      },
      nested: {
        type: "object",
        properties: { n: { type: "integer" } },
        required: ["n"],
      },
    },
  };
  const stripped = stripSchemaForGemini(schema) as any;
  assert.equal(stripped.additionalProperties, undefined);
  assert.deepEqual(stripped.properties.path, {
    type: "string",
    nullable: true,
    description: "Collection path",
  });
  assert.deepEqual(stripped.properties.tags, {
    type: "array",
    items: { type: "string", enum: ["a", "b"] },
  });
  assert.deepEqual(stripped.required, ["path"]);
});
