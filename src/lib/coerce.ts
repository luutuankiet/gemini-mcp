/**
 * Bidirectional Shim: Description Enrichment + Argument Coercion
 *
 * When gemini-mcp flattens a multi-type anyOf to a single type (required by
 * Gemini's schema spec), information is lost. This module compensates both ways:
 *
 * OUTBOUND (tools/list → Gemini):
 *   enrichDescriptions() appends lost type info to property descriptions,
 *   telling Gemini "you can also pass a JSON-encoded array here".
 *
 * INBOUND (tools/call → MCP server):
 *   coerceArguments() parses JSON-encoded strings back into their original
 *   types (array, object, integer, etc.) when the original schema expected them.
 *
 * Together these make the shim lossless at the semantic level:
 * - Gemini knows about ALL accepted types (via enriched descriptions)
 * - MCP server receives correctly-typed arguments (via coercion)
 *
 * See: docs/GEMINI_SCHEMA_SPEC.md
 */

// ---------------------------------------------------------------------------
// Outbound: Description Enrichment
// ---------------------------------------------------------------------------

/**
 * Walk original and transformed schemas in parallel. Where the original had
 * a multi-type anyOf but the transform flattened it, append a note to the
 * transformed property's description listing the alternative types.
 *
 * @param original  - Dereferenced schema (has anyOf, no $ref)
 * @param transformed - Gemini-compatible schema (anyOf flattened)
 * @returns transformed schema with enriched descriptions
 */
export function enrichDescriptions(original: Record<string, any>, transformed: Record<string, any>): Record<string, any> {
  const result = structuredClone(transformed)
  enrichNode(original, result)
  return result
}

function enrichNode(orig: any, trans: any): void {
  if (!orig || !trans || typeof orig !== 'object' || typeof trans !== 'object') return

  const origProps = orig.properties
  const transProps = trans.properties
  if (!origProps || !transProps) return

  for (const [key, origProp] of Object.entries(origProps) as [string, any][]) {
    const transProp = transProps[key]
    if (!origProp || !transProp) continue

    // Check: did we lose anyOf variants during flattening?
    if (origProp.anyOf && Array.isArray(origProp.anyOf)) {
      const nonNull = origProp.anyOf.filter((v: any) => !isNullType(v))

      if (nonNull.length > 1) {
        // We flattened to the first type — describe the alternatives
        const altTypes = nonNull.slice(1).map((v: any) => describeSchema(v))
        const note = `[Also accepts: ${altTypes.join('; ')}. Pass as JSON string.]`
        const existing = transProp.description || ''
        transProp.description = existing ? `${existing} ${note}` : note
      }
    }

    // Recurse into nested properties
    if (origProp.properties && transProp.properties) {
      enrichNode(origProp, transProp)
    }

    // Recurse into array items
    if (origProp.items && transProp.items && !Array.isArray(origProp.items)) {
      enrichNode(origProp.items, transProp.items)
    }
  }
}

// ---------------------------------------------------------------------------
// Inbound: Argument Coercion
// ---------------------------------------------------------------------------

/**
 * Coerce tool call arguments to match the original (pre-transform) schema.
 *
 * When Gemini sends a JSON-encoded string for a field that originally accepted
 * array/object/number/boolean, parse it back to the correct type.
 *
 * Safe by design:
 * - Only coerces when the original schema had a multi-type anyOf
 * - Only parses if the result matches one of the original anyOf types
 * - Falls through to string if parsing fails (legitimate string value)
 *
 * @param args            - Tool call arguments from Gemini
 * @param originalSchema  - Dereferenced original schema (has anyOf)
 * @returns coerced arguments
 */
export function coerceArguments(args: Record<string, any>, originalSchema: Record<string, any>): Record<string, any> {
  const props = originalSchema.properties
  if (!props || !args || typeof args !== 'object') return args

  const result = { ...args }

  for (const [key, value] of Object.entries(result)) {
    const propSchema = (props as Record<string, any>)[key]
    if (!propSchema) continue

    // Coerce: string → original type when anyOf was flattened
    if (propSchema.anyOf && typeof value === 'string') {
      const nonNull = (propSchema.anyOf as any[]).filter((v) => !isNullType(v))
      const targetTypes = nonNull
        .filter((v) => ['array', 'object', 'integer', 'number', 'boolean'].includes(v.type))
        .map((v) => v.type as string)

      if (targetTypes.length > 0) {
        try {
          const parsed = JSON.parse(value)
          if (matchesAnyType(parsed, targetTypes)) {
            result[key] = parsed
          }
          // If parsed but doesn't match target types, keep as string
        } catch {
          // Not valid JSON — legitimate string value, keep as-is
        }
      }
    }

    // Recurse into nested objects
    if (typeof value === 'object' && value !== null && !Array.isArray(value) && propSchema.properties) {
      result[key] = coerceArguments(value, propSchema)
    }
  }

  return result
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function matchesAnyType(value: any, types: string[]): boolean {
  for (const type of types) {
    if (type === 'array' && Array.isArray(value)) return true
    if (type === 'object' && typeof value === 'object' && value !== null && !Array.isArray(value)) return true
    if (type === 'integer' && Number.isInteger(value)) return true
    if (type === 'number' && typeof value === 'number') return true
    if (type === 'boolean' && typeof value === 'boolean') return true
  }
  return false
}

function isNullType(schema: any): boolean {
  if (!schema || typeof schema !== 'object') return false
  return schema.type === 'null' || schema.type === 'NULL'
}

/**
 * Generate a compact human-readable description of a schema type.
 * Used in description enrichment notes.
 */
function describeSchema(schema: any): string {
  if (!schema || typeof schema !== 'object') return 'unknown'

  if (schema.type === 'array') {
    if (schema.items) {
      return `array of ${describeSchema(schema.items)}`
    }
    return 'array'
  }

  if (schema.type === 'object') {
    if (schema.properties) {
      const props = Object.entries(schema.properties)
        .slice(0, 5) // cap at 5 props to keep descriptions concise
        .map(([k, v]: [string, any]) => `${k}: ${v.type || 'any'}`)
        .join(', ')
      const more = Object.keys(schema.properties).length > 5 ? ', ...' : ''
      return `{${props}${more}}`
    }
    return 'object'
  }

  return schema.type || 'unknown'
}
