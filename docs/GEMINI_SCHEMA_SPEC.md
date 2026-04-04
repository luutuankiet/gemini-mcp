# Gemini Schema Compatibility Reference

> Source: https://ai.google.dev/api/caching#Schema
> Last verified: 2026-04-04

This document captures the Gemini Schema spec constraints that drive our
`transforms.ts` pipeline. Consult this before modifying transform rules.

## Gemini Schema Object

Gemini implements a **strict subset of OpenAPI 3.0 schema**. Not all JSON Schema
fields are supported. The table below is the authoritative list.

### Supported Fields

| Field                | Type                                             | Required | Notes                                                                       |
| -------------------- | ------------------------------------------------ | -------- | --------------------------------------------------------------------------- |
| `type`               | enum(STRING,NUMBER,INTEGER,BOOLEAN,ARRAY,OBJECT) | **Yes**  | Every schema node MUST have this. No NULL type exists.                      |
| `format`             | string                                           | No       | Any value allowed, most don't trigger special behavior                      |
| `title`              | string                                           | No       | Supported but we strip it (empirically caused issues in older API versions) |
| `description`        | string                                           | No       | Markdown allowed                                                            |
| `nullable`           | boolean                                          | No       | Use this instead of `type: null`                                            |
| `enum[]`             | string[]                                         | No       | For STRING type with enum format                                            |
| `maxItems`           | int64                                            | No       | For ARRAY type                                                              |
| `minItems`           | int64                                            | No       | For ARRAY type                                                              |
| `properties`         | map<string, Schema>                              | No       | For OBJECT type                                                             |
| `required[]`         | string[]                                         | No       | For OBJECT type                                                             |
| `minProperties`      | int64                                            | No       | For OBJECT type                                                             |
| `maxProperties`      | int64                                            | No       | For OBJECT type                                                             |
| `minLength`          | int64                                            | No       | For STRING type                                                             |
| `maxLength`          | int64                                            | No       | For STRING type                                                             |
| `pattern`            | string                                           | No       | Regex for STRING type                                                       |
| `example`            | any                                              | No       | Only on root schema                                                         |
| `anyOf[]`            | Schema[]                                         | No       | Subschema validation (NOT union types — see below)                          |
| `propertyOrdering[]` | string[]                                         | No       | Non-standard, controls property order in response                           |
| `default`            | any                                              | No       | Accepted but ignored (documentation only, no validation)                    |
| `items`              | Schema                                           | No       | For ARRAY type                                                              |
| `minimum`            | number                                           | No       | For INTEGER/NUMBER type                                                     |
| `maximum`            | number                                           | No       | For INTEGER/NUMBER type                                                     |

### NOT Supported (stripped by transforms.ts)

| Field                   | Why Stripped                                          |
| ----------------------- | ----------------------------------------------------- |
| `$ref`                  | Not supported — degrades to STRING silently (LOG-001) |
| `$defs` / `definitions` | Only useful with $ref                                 |
| `$id`                   | Not in spec                                           |
| `$schema`               | Not in spec                                           |
| `additionalProperties`  | Not in spec                                           |
| `not`                   | Not in spec                                           |
| `dependentRequired`     | Not in spec                                           |
| `dependentSchemas`      | Not in spec                                           |
| `prefixItems`           | Not in spec                                           |
| `contains`              | Not in spec                                           |
| `unevaluatedProperties` | Not in spec                                           |
| `unevaluatedItems`      | Not in spec                                           |
| `contentMediaType`      | Not in spec                                           |
| `contentEncoding`       | Not in spec                                           |
| `multipleOf`            | Not in spec                                           |
| `exclusiveMinimum`      | Not in spec — converted to `minimum`                  |
| `exclusiveMaximum`      | Not in spec — converted to `maximum`                  |
| `if` / `then` / `else`  | Not in spec                                           |
| `const`                 | Not in spec — converted to single-value `enum`        |

### Fields We Strip But Spec Supports

| Field              | Why We Still Strip                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `title`            | Empirically caused 400 errors in older Gemini API versions. Safe to re-enable with testing. |
| `default`          | Spec says "ignored" — stripping is harmless and reduces payload size.                       |
| `propertyOrdering` | Was not in spec when transforms were written. Now supported. Safe to re-enable.             |

## Critical Constraint: `type` is Required

**Every schema node MUST have a `type` field.** This is the key constraint
that drives our anyOf/oneOf handling.

A schema node like:

```json
{ "anyOf": [{ "type": "string" }, { "type": "integer" }] }
```

has NO top-level `type` → Gemini rejects with:

```
400 INVALID_ARGUMENT: schema didn't specify the schema type field
```

### Implication for Union Types

JSON Schema uses `anyOf`/`oneOf` for union types (e.g., `string | integer`).
Gemini's `anyOf` field exists but is for **subschema validation**, not union types.
Since `type` is required, you can't represent a true union — every node must
commit to a single type.

## Transform Strategy: anyOf/oneOf Flattening

Our transform **always flattens** anyOf/oneOf to a single typed schema:

| Input                 | Output                       | Rule                     |
| --------------------- | ---------------------------- | ------------------------ |
| `anyOf[T, null]`      | `{type: T, nullable: true}`  | Strip null, set nullable |
| `anyOf[T]`            | `{...T}`                     | Unwrap single item       |
| `anyOf[T1, T2, null]` | `{type: T1, nullable: true}` | Pick first non-null type |
| `anyOf[T1, T2]`       | `{type: T1}`                 | Pick first type          |
| `oneOf[...]`          | Same as anyOf                | Treated identically      |
| `allOf[S1, S2]`       | merged(S1, S2)               | Merge all schemas        |

**Why "pick first"?** The first variant in an anyOf is typically the primary/most
common type. This is a lossy transform — the LLM loses awareness of alternative
formats. However, the property `description` (preserved by transforms) usually
documents all accepted formats. The alternative (keeping anyOf without type)
causes hard 400 errors.

### Real-World Example: `create_event.reminders`

workspace-mcp declares:

```json
{
  "reminders": {
    "anyOf": [
      { "type": "string" },
      {
        "type": "array",
        "items": { "type": "object", "properties": { "method": { "type": "string" }, "minutes": { "type": "integer" } } }
      },
      { "type": "null" }
    ]
  }
}
```

After transform:

```json
{
  "reminders": {
    "type": "string",
    "nullable": true
  }
}
```

The array variant is lost, but:

1. The tool works — no 400 error
2. The LLM can still pass reminder strings
3. workspace-mcp handles the actual validation

## Valid Gemini Type Values

| Type      | Description                           |
| --------- | ------------------------------------- |
| `STRING`  | String values                         |
| `NUMBER`  | Floating-point numbers                |
| `INTEGER` | Integer numbers                       |
| `BOOLEAN` | True/false                            |
| `ARRAY`   | Ordered list (requires `items`)       |
| `OBJECT`  | Key-value map (requires `properties`) |

**There is no NULL type.** Use `nullable: true` on any type instead.

## Changelog

| Date       | Change                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------- |
| 2026-04-04 | Initial spec capture. anyOf/oneOf flattening implemented (was keeping multi-type anyOf which Gemini rejects). |
