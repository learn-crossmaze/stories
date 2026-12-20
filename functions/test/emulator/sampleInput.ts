import { randomUUID } from 'node:crypto';

import type { z } from 'zod';

/**
 * A made-up input that passes an action's own validation, so a call reaches the handler (and its permission check)
 * instead of stopping at "please check …". Ids come from `ids` by field name (records the test made, so handlers get
 * past "not found"); every other string is the first sample the field accepts. Optional fields and fields with a
 * default are left out. Synthetic data only.
 */
export function sampleInput(schema: z.ZodType, ids: Record<string, string>): unknown {
  return sample(schema, '', ids, 0);
}

/**
 * `sampleInput`, then the same with each other value of every choice at the top level (e.g. each `kind` an action
 * takes), as long as the action's validation still accepts it: one handler often checks each choice differently.
 */
export function sampleInputs(schema: z.ZodType, ids: Record<string, string>, extra: Record<string, unknown> = {}): Record<string, unknown>[] {
  const base = { ...(sampleInput(schema, ids) as Record<string, unknown>), ...extra };
  const def = defOf(schema);
  if (def.type !== 'object') return [base];
  const variants = Object.entries(def.shape as Record<string, z.ZodType>).flatMap(([key, field]) => {
    const f = defOf(field);
    return f.type === 'enum'
      ? Object.values(f.entries as Record<string, unknown>)
          .slice(1)
          .map((v) => ({ ...base, [key]: v }))
      : [];
  });
  return [base, ...variants.filter((v) => accepts(schema, v))];
}

interface Def {
  type: string;
  [k: string]: unknown;
}
const defOf = (s: z.ZodType) => (s as unknown as { _zod: { def: Def } })._zod.def;
const accepts = (s: z.ZodType, v: unknown) => s.safeParse(v).success;

/** Strings a field may take, tried in order: ids, dates and times, codes, numbers, words, addresses, a base64 file. */
const STRINGS = [
  'abc123',
  'Sample text for a test',
  '2026-11-20',
  '2026-11',
  '2026',
  '10:00',
  'sample@example.test',
  'https://example.test/sample.png',
  '560001',
  '+91 98765 43210',
  'ABCDE1234F',
  'HDFC0001234',
  '123456789012',
  'HRA',
  'en',
  'rzp_test_abcdefghijklmn',
  'sample_template',
  'sample-slug',
  '/sample',
  'S-{SEQ}',
  'aGVsbG8gd29ybGQhIGhlbGxvIHdvcmxkIQ==',
];

function sample(schema: z.ZodType, key: string, ids: Record<string, string>, index: number): unknown {
  const def = defOf(schema);
  const inner = (name: string) => def[name] as z.ZodType;
  switch (def.type) {
    case 'optional':
    case 'default':
    case 'prefault':
      return undefined;
    case 'nullable': {
      const v = sample(inner('innerType'), key, ids, index);
      return v === undefined ? null : v;
    }
    case 'readonly':
    case 'catch':
    case 'nonoptional':
      return sample(inner('innerType'), key, ids, index);
    case 'pipe':
      return sample(inner('in'), key, ids, index);
    case 'lazy':
      return sample((def.getter as () => z.ZodType)(), key, ids, index);
    case 'object': {
      const out: Record<string, unknown> = {};
      for (const [k, field] of Object.entries(def.shape as Record<string, z.ZodType>)) {
        const v = sample(field, k, ids, 0);
        if (v !== undefined) out[k] = v;
      }
      return out;
    }
    case 'array': {
      const min = ((def.checks as { _zod: { def: { check: string; minimum?: number } } }[] | undefined) ?? []).map((c) => c._zod.def).find((c) => c.check === 'min_length')?.minimum ?? 0;
      return Array.from({ length: min }, (_, i) => sample(inner('element'), key, ids, i));
    }
    case 'tuple':
      return (def.items as z.ZodType[]).map((item, i) => sample(item, key, ids, i));
    case 'record':
      return {};
    case 'enum':
      return Object.values(def.entries as Record<string, unknown>)[0];
    case 'literal':
      return (def.values as unknown[])[0];
    case 'boolean':
      return false;
    case 'number':
    case 'int':
      return [1, 0, 1000, 100_000, 2026, 10, 5, 30, 50].find((n) => accepts(schema, n)) ?? 1;
    case 'union': {
      for (const option of def.options as z.ZodType[]) {
        const v = sample(option, key, ids, index);
        if (v !== undefined && accepts(schema, v)) return v;
      }
      return undefined;
    }
    case 'string': {
      if (key === 'requestId' || def.format === 'uuid') return randomUUID();
      const known = ids[key];
      const candidates = [...(known ? [known] : []), ...STRINGS].map((s) => (index ? `${s}${index}` : s));
      return candidates.find((c) => accepts(schema, c)) ?? [...(known ? [known] : []), ...STRINGS].find((c) => accepts(schema, c)) ?? 'abc123';
    }
    case 'any':
    case 'unknown':
      return null;
    default:
      return undefined;
  }
}
