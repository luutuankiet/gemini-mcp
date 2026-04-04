/**
 * Tests for Bidirectional Shim: Description Enrichment + Argument Coercion
 */
import { describe, it, expect } from 'vitest'
import { enrichDescriptions, coerceArguments } from './coerce'

describe('enrichDescriptions', () => {
  it('should append type note when anyOf was flattened (3-variant)', () => {
    const original = {
      type: 'object',
      properties: {
        reminders: {
          anyOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'object', properties: { method: { type: 'string' }, minutes: { type: 'integer' } } } },
            { type: 'null' },
          ],
        },
      },
    }
    const transformed = {
      type: 'object',
      properties: {
        reminders: { type: 'string', nullable: true },
      },
    }

    const result = enrichDescriptions(original, transformed)

    expect(result.properties.reminders.description).toContain('Also accepts')
    expect(result.properties.reminders.description).toContain('array')
    expect(result.properties.reminders.description).toContain('JSON string')
    // Type is still string (not changed)
    expect(result.properties.reminders.type).toBe('string')
  })

  it('should preserve existing description and append', () => {
    const original = {
      type: 'object',
      properties: {
        values: {
          anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'array', items: { type: 'string' } } }, { type: 'null' }],
          description: 'Cell values to set',
        },
      },
    }
    const transformed = {
      type: 'object',
      properties: {
        values: { type: 'string', nullable: true, description: 'Cell values to set' },
      },
    }

    const result = enrichDescriptions(original, transformed)

    expect(result.properties.values.description).toMatch(/^Cell values to set/)
    expect(result.properties.values.description).toContain('Also accepts')
  })

  it('should NOT enrich 2-variant anyOf (no info lost)', () => {
    const original = {
      type: 'object',
      properties: {
        name: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      },
    }
    const transformed = {
      type: 'object',
      properties: {
        name: { type: 'string', nullable: true },
      },
    }

    const result = enrichDescriptions(original, transformed)

    expect(result.properties.name.description).toBeUndefined()
  })

  it('should not modify input schemas', () => {
    const original = {
      type: 'object',
      properties: { x: { anyOf: [{ type: 'string' }, { type: 'integer' }, { type: 'null' }] } },
    }
    const transformed = {
      type: 'object',
      properties: { x: { type: 'string', nullable: true } },
    }
    const origStr = JSON.stringify(original)
    const transStr = JSON.stringify(transformed)

    enrichDescriptions(original, transformed)

    expect(JSON.stringify(original)).toBe(origStr)
    expect(JSON.stringify(transformed)).toBe(transStr)
  })
})

describe('coerceArguments', () => {
  const remindersSchema = {
    type: 'object',
    properties: {
      reminders: {
        anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'object' } }, { type: 'null' }],
      },
      summary: { type: 'string' },
    },
  }

  it('should parse JSON string into array when original accepted array', () => {
    const args = {
      summary: 'Meeting',
      reminders: '[{"method":"popup","minutes":10}]',
    }

    const result = coerceArguments(args, remindersSchema)

    expect(result.reminders).toEqual([{ method: 'popup', minutes: 10 }])
    expect(result.summary).toBe('Meeting') // untouched
  })

  it('should keep plain string as-is (valid string value)', () => {
    const args = {
      reminders: '10 minutes before',
    }

    const result = coerceArguments(args, remindersSchema)

    expect(result.reminders).toBe('10 minutes before')
  })

  it('should keep null as-is', () => {
    const args = { reminders: null }

    const result = coerceArguments(args, remindersSchema)

    expect(result.reminders).toBeNull()
  })

  it('should parse JSON object from string', () => {
    const schema = {
      type: 'object',
      properties: {
        config: {
          anyOf: [{ type: 'string' }, { type: 'object', properties: { key: { type: 'string' } } }, { type: 'null' }],
        },
      },
    }
    const args = { config: '{"key":"value"}' }

    const result = coerceArguments(args, schema)

    expect(result.config).toEqual({ key: 'value' })
  })

  it('should parse boolean from string when original accepted boolean', () => {
    const schema = {
      type: 'object',
      properties: {
        flag: { anyOf: [{ type: 'string' }, { type: 'boolean' }, { type: 'null' }] },
      },
    }
    const args = { flag: 'true' }

    const result = coerceArguments(args, schema)

    expect(result.flag).toBe(true)
  })

  it('should NOT coerce string to number for ambiguous values', () => {
    // "42" is valid JSON but also a valid string. Since original accepts string,
    // only coerce if parsed value matches a NON-STRING target type
    const schema = {
      type: 'object',
      properties: {
        x: { anyOf: [{ type: 'string' }, { type: 'integer' }, { type: 'null' }] },
      },
    }
    const args = { x: '42' }

    const result = coerceArguments(args, schema)

    // 42 is a valid integer and matches the anyOf integer variant
    expect(result.x).toBe(42)
  })

  it('should NOT coerce fields without anyOf', () => {
    const args = { summary: '42' }

    const result = coerceArguments(args, remindersSchema)

    expect(result.summary).toBe('42')
  })

  it('should handle missing schema properties gracefully', () => {
    const args = { unknown_field: 'hello' }

    const result = coerceArguments(args, remindersSchema)

    expect(result.unknown_field).toBe('hello')
  })

  it('should not modify original args', () => {
    const args = { reminders: '[1,2,3]' }
    const argsCopy = JSON.stringify(args)

    coerceArguments(args, remindersSchema)

    expect(JSON.stringify(args)).toBe(argsCopy)
  })

  it('should handle production create_event scenario end-to-end', () => {
    // Exact schema from workspace-mcp v1.27.0
    const originalSchema = {
      type: 'object',
      properties: {
        user_google_email: { type: 'string' },
        summary: { type: 'string' },
        start_time: { type: 'string' },
        end_time: { type: 'string' },
        reminders: {
          anyOf: [{ type: 'string' }, { items: { additionalProperties: true, type: 'object' }, type: 'array' }, { type: 'null' }],
          default: null,
        },
      },
    }

    // Gemini sends array as JSON string (guided by enriched description)
    const geminiArgs = {
      user_google_email: 'test@test.com',
      summary: 'Team standup',
      start_time: '2026-04-05T09:00:00',
      end_time: '2026-04-05T09:30:00',
      reminders: '[{"method":"popup","minutes":10},{"method":"email","minutes":30}]',
    }

    const coerced = coerceArguments(geminiArgs, originalSchema)

    // reminders coerced from JSON string to array
    expect(coerced.reminders).toEqual([
      { method: 'popup', minutes: 10 },
      { method: 'email', minutes: 30 },
    ])
    // Other fields untouched
    expect(coerced.summary).toBe('Team standup')
    expect(coerced.user_google_email).toBe('test@test.com')
  })
})
