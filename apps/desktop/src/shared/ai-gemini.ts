export type GeminiThinkingLevel = 'default' | 'minimal' | 'low' | 'medium' | 'high';

export interface GeminiModelOption {
  id: string;
  label: string;
  description: string;
  supportsThinkingLevel: boolean;
}

export const DEFAULT_GEMINI_MODEL = 'gemini-4-neon';
export const DEFAULT_GEMINI_CHAT_MAX_OUTPUT_TOKENS = 2048;

export const GEMINI_4_MODELS: readonly GeminiModelOption[] = [
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon', // i18n-exempt
    description: '均衡推薦：高推理能力與快速回應',
    supportsThinkingLevel: true,
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon', // i18n-exempt
    description: '旗艦深度推理：複雜問題診斷與長流程分析',
    supportsThinkingLevel: true,
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen', // i18n-exempt
    description: '快速輕量：即時狀態問答與日常任務',
    supportsThinkingLevel: true,
  },
  {
    id: 'gemini-helium',
    label: 'Gemini Helium', // i18n-exempt
    description: '極速高頻：低延遲快速回覆',
    supportsThinkingLevel: true,
  },
] as const;

export const GEMINI_THINKING_LEVELS: ReadonlyArray<{ value: GeminiThinkingLevel; label: string }> = [
  { value: 'default', label: '預設 (Default)' }, // i18n-exempt
  { value: 'minimal', label: '極低 (Minimal)' }, // i18n-exempt
  { value: 'low', label: '低 (Low)' }, // i18n-exempt
  { value: 'medium', label: '中 (Medium)' }, // i18n-exempt
  { value: 'high', label: '高 (High)' }, // i18n-exempt
] as const;

export function resolveGeminiModel(model?: string | null): string {
  const trimmed = (model ?? '').trim();
  return trimmed.length > 0 ? trimmed : DEFAULT_GEMINI_MODEL;
}

export function geminiModelDisplayName(model?: string | null): string {
  const id = resolveGeminiModel(model);
  const found = GEMINI_4_MODELS.find((m) => m.id === id);
  return found ? found.label : id;
}

/**
 * Resolve the effective `thinkingLevel` sent to Gemini REST API.
 * When set to `'default'`, `gemini-helium` automatically uses `'minimal'`
 * for ultra-low-latency chat responses unless the user explicitly overrides it.
 */
export function resolveGeminiThinkingLevel(
  modelId: string,
  requested?: GeminiThinkingLevel | null,
): Exclude<GeminiThinkingLevel, 'default'> | undefined {
  if (requested && requested !== 'default') {
    return requested;
  }
  if (resolveGeminiModel(modelId) === 'gemini-helium') {
    return 'minimal';
  }
  return undefined;
}

function isUserTextTurn(c: GeminiContent): boolean {
  return c.role === 'user' && c.parts.some((p) => typeof p.text === 'string' && !p.functionResponse);
}

/**
 * Keep only the most recent `maxTurns` conversation turns on clean user-text
 * boundaries (never splitting a functionCall / functionResponse pair), and
 * strip bulky internal `thought` text parts from older completed model turns
 * while preserving `thoughtSignature` metadata required by Gemini APIs.
 */
export function pruneGeminiHistory(
  contents: readonly GeminiContent[],
  maxTurns = 8,
): GeminiContent[] {
  if (contents.length === 0) return [];
  const limit = Math.max(1, maxTurns);

  let startIdx = 0;
  let userTurnsSeen = 0;
  for (let i = contents.length - 1; i >= 0; i--) {
    if (isUserTextTurn(contents[i]!)) {
      userTurnsSeen++;
      if (userTurnsSeen >= limit) {
        startIdx = i;
        break;
      }
    }
  }

  return contents.slice(startIdx).map((turn) => {
    if (turn.role !== 'model') return turn;
    const prunedParts = turn.parts.filter((p) => {
      if (p.thought === true && !p.functionCall && !p.thoughtSignature) {
        return false;
      }
      return true;
    });
    return {
      role: turn.role,
      parts: prunedParts.length > 0 ? prunedParts : turn.parts,
    };
  });
}

export interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: {
    id?: string;
    name: string;
    args?: Record<string, unknown>;
  };
  functionResponse?: {
    id?: string;
    name: string;
    response: Record<string, unknown>;
  };
  [key: string]: unknown;
}

export interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

export interface GeminiFunctionDeclaration {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
}

const UNSUPPORTED_SCHEMA_KEYS = new Set([
  '$schema',
  '$id',
  '$ref',
  '$defs',
  'definitions',
  'additionalProperties',
  'propertyNames',
  'patternProperties',
  'examples',
  'const',
  'exclusiveMinimum',
  'exclusiveMaximum',
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Convert a JSON Schema (e.g. from Zod v4 `toJSONSchema`) into a subset
 * accepted by the Gemini REST API `functionDeclarations[].parameters`.
 */
export function toGeminiSchema(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) {
    return { type: 'object' };
  }

  // Handle `anyOf` / `oneOf` unions (Gemini rejects them directly in many cases).
  const unionKey = Array.isArray(raw.anyOf) ? 'anyOf' : Array.isArray(raw.oneOf) ? 'oneOf' : null;
  if (unionKey) {
    const branches = (raw[unionKey] as unknown[]).filter(isPlainObject);
    const hasNull = branches.some((b) => b.type === 'null');
    const nonNull = branches.filter((b) => b.type !== 'null');
    const baseDesc = typeof raw.description === 'string' ? raw.description : undefined;

    if (nonNull.length === 1) {
      const converted = toGeminiSchema(nonNull[0]);
      if (hasNull) converted.nullable = true;
      if (baseDesc && !converted.description) converted.description = baseDesc;
      return converted;
    }

    // Multiple non-null branches: try to pick a clean common type.
    const types = new Set(nonNull.map((b) => (typeof b.type === 'string' ? b.type : undefined)).filter(Boolean));
    if (types.size === 1 && types.has('string')) {
      const enumVals = nonNull.flatMap((b) =>
        Array.isArray(b.enum) ? b.enum : typeof b.const === 'string' ? [b.const] : [],
      );
      const out: Record<string, unknown> = { type: 'string' };
      if (enumVals.length > 0) out.enum = [...new Set(enumVals)];
      if (hasNull) out.nullable = true;
      if (baseDesc) out.description = baseDesc;
      return out;
    }
    if (types.size === 1 && types.has('object')) {
      // Merge object properties from all branches (e.g. discriminated unions).
      const mergedProps: Record<string, unknown> = {};
      for (const b of nonNull) {
        const sub = toGeminiSchema(b);
        if (isPlainObject(sub.properties)) {
          for (const [k, v] of Object.entries(sub.properties)) {
            if (!(k in mergedProps)) mergedProps[k] = v;
          }
        }
      }
      const out: Record<string, unknown> = {
        type: 'object',
        ...(Object.keys(mergedProps).length > 0 ? { properties: mergedProps } : {}),
      };
      if (hasNull) out.nullable = true;
      if (baseDesc) out.description = baseDesc;
      return out;
    }

    // Fallback for mixed primitive unions (e.g. string | number | literal):
    // preserve description and use string (the model will still see the description).
    const first = nonNull[0];
    const out: Record<string, unknown> = first ? toGeminiSchema(first) : { type: 'string' };
    if (hasNull) out.nullable = true;
    if (baseDesc) out.description = baseDesc;
    return out;
  }

  const out: Record<string, unknown> = {};

  if (raw.const !== undefined) {
    out.type = typeof raw.const === 'number' ? 'number' : typeof raw.const === 'boolean' ? 'boolean' : 'string';
    if (typeof raw.const === 'string') out.enum = [raw.const];
  }

  for (const [key, val] of Object.entries(raw)) {
    if (UNSUPPORTED_SCHEMA_KEYS.has(key)) continue;

    if (key === 'properties' && isPlainObject(val)) {
      const props: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(val)) {
        props[pk] = toGeminiSchema(pv);
      }
      out.properties = props;
      continue;
    }

    if (key === 'items') {
      out.items = Array.isArray(val)
        ? toGeminiSchema(val[0] ?? { type: 'string' })
        : toGeminiSchema(val);
      continue;
    }

    if (key === 'enum' && Array.isArray(val)) {
      const strs = val.filter((v): v is string => typeof v === 'string');
      if (strs.length === val.length && strs.length > 0) {
        out.enum = strs;
        if (!out.type) out.type = 'string';
      }
      continue;
    }

    if (key === 'type' && Array.isArray(val)) {
      const nonNull = val.filter((v) => v !== 'null');
      if (val.includes('null')) out.nullable = true;
      out.type = typeof nonNull[0] === 'string' ? nonNull[0] : 'string';
      continue;
    }

    out[key] = val;
  }

  if (out.type === 'object' && isPlainObject(out.properties) && Array.isArray(out.required)) {
    const props = out.properties;
    const filtered = out.required.filter((r): r is string => typeof r === 'string' && r in props);
    if (filtered.length > 0) out.required = filtered;
    else delete out.required;
  } else if (out.type === 'object' && !isPlainObject(out.properties)) {
    delete out.required;
  }

  if (out.type === 'array' && !isPlainObject(out.items)) {
    out.items = { type: 'string' };
  }

  if (!out.type) {
    out.type = isPlainObject(out.properties) ? 'object' : 'string';
  }

  return out;
}

export function buildGeminiFunctionDeclarations(
  tools: ReadonlyArray<{ name: string; description: string; input_schema?: unknown; inputSchema?: unknown }>,
): GeminiFunctionDeclaration[] {
  return tools.map((t) => {
    const rawSchema = t.inputSchema ?? t.input_schema ?? { type: 'object', properties: {} };
    const sanitized = toGeminiSchema(rawSchema);
    const hasProps = isPlainObject(sanitized.properties) && Object.keys(sanitized.properties).length > 0;
    return {
      name: t.name,
      description: t.description,
      ...(hasProps ? { parameters: sanitized } : {}),
    };
  });
}
