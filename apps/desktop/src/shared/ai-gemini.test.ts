import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GEMINI_MODEL,
  GEMINI_4_MODELS,
  buildGeminiFunctionDeclarations,
  pruneGeminiHistory,
  resolveGeminiModel,
  resolveGeminiThinkingLevel,
  toGeminiSchema,
  type GeminiContent,
} from './ai-gemini';
import { AI_TOOLS, aiToolInputSchema } from './ai-tools/definitions';

function hasForbiddenKey(obj: unknown, forbidden: Set<string>): string | null {
  if (typeof obj !== 'object' || obj === null) return null;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const hit = hasForbiddenKey(item, forbidden);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (forbidden.has(k)) return k;
    const hit = hasForbiddenKey(v, forbidden);
    if (hit) return hit;
  }
  return null;
}

describe('ai-gemini', () => {
  it('lists Gemini 4 models and resolves defaults safely', () => {
    const ids = GEMINI_4_MODELS.map((m) => m.id);
    expect(ids).toContain('gemini-4-neon');
    expect(ids).toContain('gemini-4-carbon');
    expect(ids).toContain('gemini-4-hydrogen');
    expect(ids).toContain('gemini-helium');
    expect(resolveGeminiModel('')).toBe(DEFAULT_GEMINI_MODEL);
    expect(resolveGeminiModel(null)).toBe(DEFAULT_GEMINI_MODEL);
    expect(resolveGeminiModel('gemini-4-carbon')).toBe('gemini-4-carbon');
    expect(resolveGeminiModel('  gemini-custom-preview  ')).toBe('gemini-custom-preview');
  });

  it('sanitizes nullable unions, discriminated unions, and strips unsupported keywords', () => {
    const schema = toGeminiSchema({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      additionalProperties: false,
      properties: {
        opacity: {
          anyOf: [{ type: 'number' }, { type: 'null' }],
          description: 'Opacity',
        },
        target: {
          anyOf: [
            { type: 'object', properties: { kind: { const: 'servo' }, channel: { type: 'integer' } }, required: ['kind', 'channel'] },
            { type: 'object', properties: { kind: { const: 'relay' }, relay: { type: 'integer' } }, required: ['kind', 'relay'] },
          ],
        },
        missingReq: { type: 'string' },
      },
      required: ['opacity', 'nonexistent'],
    });

    const forbidden = new Set(['$schema', 'additionalProperties', 'anyOf', 'oneOf', 'const']);
    expect(hasForbiddenKey(schema, forbidden)).toBeNull();
    expect(schema.required).toEqual(['opacity']);
    const props = schema.properties as Record<string, Record<string, unknown>>;
    expect(props.opacity?.nullable).toBe(true);
    expect(props.opacity?.type).toBe('number');
    expect(props.target?.type).toBe('object');
    expect(Object.keys((props.target?.properties as Record<string, unknown>) ?? {})).toEqual(
      expect.arrayContaining(['kind', 'channel', 'relay']),
    );
  });

  it('converts every real ArduDeck AI_TOOL without leaving forbidden JSON Schema keys', () => {
    const decls = buildGeminiFunctionDeclarations(
      AI_TOOLS.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: aiToolInputSchema(tool),
      })),
    );
    expect(decls.length).toBe(AI_TOOLS.length);
    const forbidden = new Set(['$schema', 'additionalProperties', 'anyOf', 'oneOf', 'const', '$ref', '$defs']);
    for (const d of decls) {
      if (d.parameters) {
        expect(hasForbiddenKey(d.parameters, forbidden), `tool ${d.name}`).toBeNull();
      }
    }
  });

  it('defaults gemini-helium thinkingLevel to minimal while respecting explicit overrides', () => {
    expect(resolveGeminiThinkingLevel('gemini-helium', 'default')).toBe('minimal');
    expect(resolveGeminiThinkingLevel('gemini-helium', undefined)).toBe('minimal');
    expect(resolveGeminiThinkingLevel('gemini-helium', 'high')).toBe('high');
    expect(resolveGeminiThinkingLevel('gemini-4-neon', 'default')).toBeUndefined();
    expect(resolveGeminiThinkingLevel('gemini-4-neon', 'low')).toBe('low');
  });

  it('prunes old history on user-turn boundaries and drops bulky thought text while preserving thoughtSignature', () => {
    const history: GeminiContent[] = [
      { role: 'user', parts: [{ text: 'turn 1' }] },
      { role: 'model', parts: [{ text: 'old thought', thought: true }, { text: 'reply 1' }] },
      { role: 'user', parts: [{ text: 'turn 2' }] },
      {
        role: 'model',
        parts: [
          { text: 'internal reasoning', thought: true },
          { functionCall: { name: 'get_vehicle_snapshot', args: {} }, thoughtSignature: 'sig-1' },
        ],
      },
      { role: 'user', parts: [{ functionResponse: { name: 'get_vehicle_snapshot', response: { ok: true } } }] },
      { role: 'model', parts: [{ text: 'reply 2' }] },
      { role: 'user', parts: [{ text: 'turn 3' }] },
      { role: 'model', parts: [{ text: 'reply 3' }] },
    ];

    const pruned = pruneGeminiHistory(history, 2);
    // Should start at 'turn 2' (including its functionCall/functionResponse pair)
    expect(pruned[0]?.parts[0]?.text).toBe('turn 2');
    expect(pruned[1]?.parts).toEqual([
      { functionCall: { name: 'get_vehicle_snapshot', args: {} }, thoughtSignature: 'sig-1' },
    ]);
    expect(pruned[2]?.parts[0]?.functionResponse?.name).toBe('get_vehicle_snapshot');
    expect(pruned[pruned.length - 1]?.parts[0]?.text).toBe('reply 3');
  });
});
