import { readFileSync } from 'node:fs';
import { resolveSecretReference } from '../secrets/reference.mjs';
import { JUDGMENT_SCHEMA_PATH } from './prompt.mjs';
import { validForcedDecision, validJudgment } from './judge.mjs';
import { ClaudeJudgeError, retryAfterMs, splitPrompt } from './claude-judge.mjs';

// The OpenAI API judge runner (runner 'openai'): the same adapter contract as claudeApiAdapter, one
// Responses API call per judgment with a JSON-schema output format. Failures carry the same stable errorCode set:
//   auth  401/403 or no key    billing  429 insufficient_quota or 402    rate_limited  other 429
//   unavailable  network, timeout or 5xx    invalid_output  not JSON or not the schema    refused  a refusal item
// Error text is built from the HTTP status and the API error code only; it never carries the key or a body.

export const OPENAI_EFFORTS = Object.freeze(['none', 'minimal', 'low', 'medium', 'high', 'xhigh']);
const ENDPOINT = 'https://api.openai.com/v1/responses';

// Strict structured outputs need every property listed in required. An optional property becomes required
// and nullable; pruneOptionalNulls removes those nulls again before validation, so the answer has the
// original shape. Keywords strict mode does not take ($schema, title, default) are dropped.
const nullable = (rule) => {
  if (rule.$ref || rule.anyOf) return { anyOf: [...(rule.anyOf ?? [{ $ref: rule.$ref }]), { type: 'null' }] };
  if (rule.enum) return { ...rule, enum: rule.enum.includes(null) ? rule.enum : [...rule.enum, null], ...(rule.type ? { type: [...new Set([...[rule.type].flat(), 'null'])] } : {}) };
  if (rule.type) return { ...rule, type: [...new Set([...[rule.type].flat(), 'null'])] };
  return rule;
};
export function strictSchema(rule) {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return rule;
  const { $schema, title, default: _default, ...rest } = rule;
  const out = { ...rest };
  if (out.$defs) out.$defs = Object.fromEntries(Object.entries(out.$defs).map(([key, value]) => [key, strictSchema(value)]));
  if (out.anyOf) out.anyOf = out.anyOf.map(strictSchema);
  if (out.items) out.items = strictSchema(out.items);
  if (out.properties) {
    const required = new Set(out.required ?? []);
    out.properties = Object.fromEntries(Object.entries(out.properties).map(([key, value]) => [key, required.has(key) ? strictSchema(value) : nullable(strictSchema(value))]));
    out.required = Object.keys(out.properties);
    out.additionalProperties = false;
  }
  return out;
}
export function pruneOptionalNulls(value, rule, root = rule) {
  if (!rule || value === null || typeof value !== 'object') return value;
  if (rule.$ref) return pruneOptionalNulls(value, root.$defs?.[rule.$ref.split('/').at(-1)], root);
  if (rule.anyOf) {
    const objectBranch = rule.anyOf.map((choice) => (choice.$ref ? root.$defs?.[choice.$ref.split('/').at(-1)] : choice)).find((choice) => choice?.properties && !Array.isArray(value));
    return objectBranch ? pruneOptionalNulls(value, objectBranch, root) : value;
  }
  if (Array.isArray(value)) return value.map((item) => pruneOptionalNulls(item, rule.items, root));
  const required = new Set(rule.required ?? []);
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === null && !required.has(key)) continue;
    out[key] = pruneOptionalNulls(item, rule.properties?.[key], root);
  }
  return out;
}
const schemaCache = new Map();
function schemaFor(schemaPath) {
  if (!schemaCache.has(schemaPath)) {
    const original = JSON.parse(readFileSync(schemaPath, 'utf8'));
    schemaCache.set(schemaPath, { strict: strictSchema(original), original });
  }
  return schemaCache.get(schemaPath);
}

export function openaiRequestBody({ model, effort, maxTokens, prompt, schema, system }) {
  const parts = system === undefined ? splitPrompt(prompt) : { system, user: prompt };
  return {
    model,
    ...(parts.system ? { instructions: parts.system } : {}),
    input: parts.user,
    reasoning: { effort },
    max_output_tokens: maxTokens,
    store: false,
    // Strict: the API enforces the schema (strictSchema form); the caller still validates every answer.
    text: { format: { type: 'json_schema', name: 'judgment', schema, strict: true } },
  };
}

function httpError(status, body, headers) {
  const code = body?.error?.code ?? body?.error?.type ?? null;
  const label = `OpenAI API HTTP ${status}${code ? ` ${code}` : ''}`;
  if (status === 402 || code === 'insufficient_quota') return new ClaudeJudgeError(label, { code: 'billing' });
  if (status === 401 || status === 403) return new ClaudeJudgeError(label, { code: 'auth' });
  if (status === 429) return new ClaudeJudgeError(label, { code: 'rate_limited', retryAfterMs: retryAfterMs(headers) });
  if (status >= 500) return new ClaudeJudgeError(label, { code: 'unavailable' });
  return new ClaudeJudgeError(label, { code: `http_${status}` });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// One structured call: returns { output, rawText, usage } or throws ClaudeJudgeError (the shared error type).
export function openaiCaller({ model, effort = 'low', maxTokens = 8192, timeoutMs = 120000, maxRetries = 2, secretRef, fetchImpl = fetch, resolveSecret = resolveSecretReference } = {}) {
  if (typeof model !== 'string' || !model.trim()) throw new Error('OpenAI judge configuration requires model');
  if (!OPENAI_EFFORTS.includes(effort)) throw new Error(`OpenAI judge effort must be one of ${OPENAI_EFFORTS.join(', ')}`);
  if (!Number.isInteger(maxTokens) || maxTokens <= 0) throw new Error('OpenAI judge maxTokens must be a positive integer');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('OpenAI judge timeoutMs must be positive');
  if (!Number.isInteger(maxRetries) || maxRetries < 0) throw new Error('OpenAI judge maxRetries must be a non-negative integer');
  const ref = secretRef ?? (process.env.OPENAI_API_KEY ? 'env:OPENAI_API_KEY' : `keychain:career-journal-openai:${process.env.USER}`);
  let keyPromise;
  const key = () => {
    keyPromise ??= resolveSecret(ref).then(({ value }) => { if (!value) throw new Error('empty'); return value; })
      .catch(() => { keyPromise = undefined; throw new ClaudeJudgeError('OpenAI API key unavailable', { code: 'auth' }); });
    return keyPromise;
  };
  const once = async (body, signal) => {
    const apiKey = await key();
    const timeout = AbortSignal.timeout(timeoutMs);
    let response;
    try {
      response = await fetchImpl(ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    } catch (error) {
      if (signal?.aborted) throw new ClaudeJudgeError('OpenAI API call cancelled', { code: 'cancelled' });
      if (timeout.aborted) throw new ClaudeJudgeError('OpenAI API timeout', { code: 'unavailable', status: 'timeout' });
      throw new ClaudeJudgeError('OpenAI API network error', { code: 'unavailable' });
    }
    // Reading the body can fail too (the connection drops or times out after the headers): that is transport.
    let text;
    try { text = await response.text(); } catch {
      if (signal?.aborted) throw new ClaudeJudgeError('OpenAI API call cancelled', { code: 'cancelled' });
      if (timeout.aborted) throw new ClaudeJudgeError('OpenAI API timeout', { code: 'unavailable', status: 'timeout' });
      throw new ClaudeJudgeError('OpenAI API network error', { code: 'unavailable' });
    }
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    if (!response.ok) throw httpError(response.status, json, response.headers);
    return json;
  };
  // schema: a plain JSON schema (it is made strict here), or { strict, original } from schemaFor.
  const call = async ({ prompt, schema, system, validate, signal }) => {
    const { strict, original } = schema?.strict ? schema : { strict: strictSchema(schema), original: schema };
    const body = openaiRequestBody({ model, effort, maxTokens, prompt, schema: strict, system });
    let json;
    for (let attempt = 0; ; attempt += 1) {
      try { json = await once(body, signal); break; } catch (error) {
        if (error.code !== 'unavailable' || attempt >= maxRetries) throw error;
        await sleep(500 * 2 ** attempt);
      }
    }
    const usage = json?.usage ?? null;
    const content = (json?.output ?? []).filter((item) => item?.type === 'message').flatMap((item) => item.content ?? []);
    if (content.some((part) => part?.type === 'refusal')) throw Object.assign(new ClaudeJudgeError('OpenAI refused the request', { code: 'refused', status: 'refused' }), { usage });
    const rawText = content.filter((part) => part?.type === 'output_text').map((part) => part.text).join('');
    const invalid = (why) => Object.assign(new ClaudeJudgeError(`OpenAI output ${why}`, { code: 'invalid_output', status: 'invalid' }), { usage, rawText });
    let output;
    try { output = pruneOptionalNulls(JSON.parse(rawText), original); } catch {
      throw invalid(json?.status === 'incomplete' ? `incomplete (${json?.incomplete_details?.reason ?? 'unknown'}) before the JSON was complete` : 'is not JSON');
    }
    if (validate && !validate(output)) {
      // Diagnostic only: CJ_OPENAI_DEBUG_DIR keeps the rejected answer (no key, no request) for schema debugging.
      if (process.env.CJ_OPENAI_DEBUG_DIR) { try { (await import('node:fs')).writeFileSync(`${process.env.CJ_OPENAI_DEBUG_DIR}/invalid-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`, rawText); } catch {} }
      throw invalid('does not match the schema');
    }
    return { output, rawText, usage };
  };
  return { call, model, effort, maxTokens, timeoutMs, maxRetries };
}

export function openaiApiAdapter({ model, effort = 'low', tier, maxTokens = 8192, timeoutMs = 120000, maxRetries = 2, secretRef, schemaPath = JUDGMENT_SCHEMA_PATH, fetchImpl, resolveSecret } = {}) {
  if (!['primary', 'escalation'].includes(tier)) throw new Error('Judge configuration requires tier primary or escalation');
  const caller = openaiCaller({ model, effort, maxTokens, timeoutMs, maxRetries, secretRef, fetchImpl, resolveSecret });
  const adapter = {
    id: `openai:${tier}:${model}`, runner: 'openai', model, tier, effort,
    cliVersion: 'responses-v1',
    timeoutMs, maxTransportRetries: maxRetries, maxTokens,
    ready: Promise.resolve(),
    async judge(request, { attemptId, signal } = {}) {
      if (typeof attemptId !== 'string' || !attemptId) throw new Error('Judge configuration requires attemptId');
      const finish = (status, extra = {}) => ({ status, output: null, rawText: '', usage: null, transportRetries: 0, ...extra });
      try {
        const { output, rawText, usage } = await caller.call({ prompt: request.prompt, schema: schemaFor(request.schemaPath ?? schemaPath),
          validate: request.forceDecision ? validForcedDecision : validJudgment, signal });
        return finish('ok', { output, rawText, usage });
      } catch (error) {
        const failure = error instanceof ClaudeJudgeError ? error : new ClaudeJudgeError('OpenAI API call failed', { code: 'adapter_error' });
        return finish(failure.status, { errorCode: failure.code, error: failure.message, usage: error.usage ?? null, rawText: error.rawText ?? '',
          ...(failure.code === 'rate_limited' ? { retryAfterMs: failure.retryAfterMs ?? null } : {}) });
      }
    },
  };
  return adapter;
}
