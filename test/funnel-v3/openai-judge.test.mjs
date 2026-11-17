// OpenAI judge runner: strict-schema conversion and pruning of optional nulls. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { strictSchema, pruneOptionalNulls, openaiCaller } from '../../src/review/openai-judge.mjs';

const SCHEMA = { type: 'object', required: ['a'], additionalProperties: false,
  properties: { a: { type: 'string' }, b: { type: 'integer' }, c: { $ref: '#/$defs/C' } },
  $defs: { C: { type: 'object', required: ['x'], properties: { x: { type: 'string' }, y: { enum: ['p', 'q'] } } } } };

test('strictSchema lists every property as required and makes optional ones nullable', () => {
  const strict = strictSchema(SCHEMA);
  assert.deepEqual(strict.required, ['a', 'b', 'c']);
  assert.deepEqual(strict.properties.b.type, ['integer', 'null']);
  assert.deepEqual(strict.properties.c.anyOf, [{ $ref: '#/$defs/C' }, { type: 'null' }]);
  assert.deepEqual(strict.$defs.C.required, ['x', 'y']);
  assert.deepEqual(strict.$defs.C.properties.y.enum, ['p', 'q', null]);
});

test('pruneOptionalNulls removes nulls of optional properties only, through $ref', () => {
  assert.deepEqual(pruneOptionalNulls({ a: 'v', b: null, c: { x: 'z', y: null } }, SCHEMA), { a: 'v', c: { x: 'z' } });
  assert.deepEqual(pruneOptionalNulls({ a: 'v', b: null, c: null }, SCHEMA), { a: 'v' });
});

const reply = (status, body) => async () => ({ ok: status < 400, status, headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body) });
const caller = (fetchImpl) => openaiCaller({ model: 'm', maxRetries: 0, fetchImpl, resolveSecret: async () => ({ value: 'k' }) });

test('a strict answer is parsed, pruned and validated; errors map to stable codes', async () => {
  const ok = await caller(reply(200, { output: [{ type: 'message', content: [{ type: 'output_text', text: '{"a":"v","b":null,"c":null}' }] }] }))
    .call({ prompt: 'p', system: null, schema: SCHEMA, validate: (o) => o.a === 'v' && !('b' in o) });
  assert.deepEqual(ok.output, { a: 'v' });
  await assert.rejects(caller(reply(429, { error: { code: 'insufficient_quota' } })).call({ prompt: 'p', system: null, schema: SCHEMA }), { code: 'billing' });
  await assert.rejects(caller(reply(401, { error: { code: 'invalid_api_key' } })).call({ prompt: 'p', system: null, schema: SCHEMA }), { code: 'auth' });
  await assert.rejects(caller(reply(429, { error: { code: 'rate_limit_exceeded' } })).call({ prompt: 'p', system: null, schema: SCHEMA }), { code: 'rate_limited' });
});

test('a body that fails to read after the headers is a transport failure (unavailable), not invalid output', async () => {
  const broken = async () => ({ ok: true, status: 200, headers: new Headers(), text: async () => { throw new TypeError('terminated'); } });
  await assert.rejects(caller(broken).call({ prompt: 'p', system: null, schema: SCHEMA }), { code: 'unavailable' });
});
