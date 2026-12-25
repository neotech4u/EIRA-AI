export type JsonSchemaType =
  | "object"
  | "array"
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "null";

/**
 * A small JSON Schema subset shared by all providers. Adapters translate this
 * to provider-specific structured-output formats.
 */
export interface JsonSchema {
  type?: JsonSchemaType | JsonSchemaType[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  const?: unknown;
  additionalProperties?: boolean | JsonSchema;
  anyOf?: JsonSchema[];
  nullable?: boolean;
}

/** Remove markdown code fences / surrounding prose and parse the JSON payload. */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error("The model returned an empty response.");
  }
  const candidates: string[] = [trimmed];
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fence?.[1]) {
    candidates.push(fence[1].trim());
  }
  const firstBrace = trimmed.indexOf("{");
  const firstBracket = trimmed.indexOf("[");
  let start = -1;
  if (firstBrace === -1) {
    start = firstBracket;
  } else if (firstBracket === -1) {
    start = firstBrace;
  } else {
    start = Math.min(firstBrace, firstBracket);
  }
  if (start !== -1) {
    const open = trimmed[start];
    const close = open === "{" ? "}" : "]";
    const end = trimmed.lastIndexOf(close);
    if (end > start) {
      candidates.push(trimmed.slice(start, end + 1));
    }
  }
  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(
    `The model did not return valid JSON: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  );
}

/** Recursively strip keywords that some structured-output APIs reject. */
export function stripSchemaForGemini(schema: JsonSchema): JsonSchema {
  const result: JsonSchema = {};
  if (schema.type) {
    if (Array.isArray(schema.type)) {
      const nonNull = schema.type.find((type) => type !== "null");
      result.type = nonNull ?? "string";
      if (schema.type.includes("null")) {
        result.nullable = true;
      }
    } else {
      result.type = schema.type;
    }
  }
  if (schema.description) result.description = schema.description;
  if (schema.enum) result.enum = schema.enum;
  if (schema.nullable) result.nullable = schema.nullable;
  if (schema.properties) {
    result.properties = {};
    for (const [key, value] of Object.entries(schema.properties)) {
      result.properties[key] = stripSchemaForGemini(value);
    }
  }
  if (schema.required?.length) result.required = [...schema.required];
  if (schema.items) result.items = stripSchemaForGemini(schema.items);
  if (schema.anyOf) result.anyOf = schema.anyOf.map(stripSchemaForGemini);
  return result;
}

function matchesType(value: unknown, type: JsonSchemaType): boolean {
  switch (type) {
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    default:
      return false;
  }
}

/** Validate the subset of JSON Schema used by our prompts. */
export function validateSchema(
  value: unknown,
  schema: JsonSchema,
  path = "$",
): string[] {
  const errors: string[] = [];
  if (schema.anyOf) {
    const passes = schema.anyOf.some(
      (option) => validateSchema(value, option, path).length === 0,
    );
    if (!passes) {
      errors.push(`${path}: does not match any allowed shape`);
    }
    return errors;
  }
  if (schema.const !== undefined && value !== schema.const) {
    errors.push(`${path}: must equal ${JSON.stringify(schema.const)}`);
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${path}: must be one of ${schema.enum.join(", ")}`);
  }
  if (value === null && (schema.nullable || schema.type === "null")) {
    return errors;
  }
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const allowed = types.filter((type) => type !== "null");
    if (
      !types.some((type) => matchesType(value, type)) &&
      !(value === null && types.includes("null"))
    ) {
      errors.push(
        `${path}: expected ${types.join(" or ")}, got ${Array.isArray(value) ? "array" : typeof value}`,
      );
      return errors;
    }
  }
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const object = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!(key in object) || object[key] === undefined) {
        errors.push(`${path}.${key}: is required`);
      }
    }
    if (schema.properties) {
      for (const [key, childSchema] of Object.entries(schema.properties)) {
        if (key in object && object[key] !== undefined) {
          errors.push(...validateSchema(object[key], childSchema, `${path}.${key}`));
        }
      }
    }
    if (schema.additionalProperties === false && schema.properties) {
      for (const key of Object.keys(object)) {
        if (!(key in schema.properties)) {
          errors.push(`${path}.${key}: is not allowed`);
        }
      }
    }
  }
  if (Array.isArray(value) && schema.items) {
    value.forEach((item, index) => {
      errors.push(...validateSchema(item, schema.items!, `${path}[${index}]`));
    });
  }
  return errors;
}
