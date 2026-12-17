// Thin client for Ollama's native /api/chat. The native API (not the OpenAI-compatible one) is used
// because it reports prompt_eval_duration and load_duration, which is where the cache story shows up.

export const OLLAMA_URL = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';

export async function ollamaChat({ model, messages, tools, think = 'low', numCtx = 32768, seed = 7, maxTokens, fetchImpl = fetch }) {
  const started = performance.now();
  const res = await fetchImpl(`${OLLAMA_URL}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      messages,
      tools,
      think,
      stream: false,
      keep_alive: '30m',
      options: { num_ctx: numCtx, temperature: 0, seed, ...(maxTokens ? { num_predict: maxTokens } : {}) },
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`ollama ${res.status}: ${text.slice(0, 300)}`);
  }
  const j = await res.json();
  const ms = (ns) => (typeof ns === 'number' ? Math.round(ns / 1e6) : 0);
  return {
    message: j.message || { role: 'assistant', content: '' },
    model: j.model || model,
    doneReason: j.done_reason || 'stop',
    inputTokens: j.prompt_eval_count ?? 0,
    outputTokens: j.eval_count ?? 0,
    promptEvalMs: ms(j.prompt_eval_duration),
    evalMs: ms(j.eval_duration),
    loadMs: ms(j.load_duration),
    wallMs: Math.round(performance.now() - started),
  };
}
