// repo-scout: answers questions about a local repository with list_files / grep / read_file.
// Every run is one gen_ai.invoke_agent span with gen_ai.chat and gen_ai.execute_tool children,
// following Sentry's manual Agent Tracing conventions.
import * as Sentry from '@sentry/node';
import { randomUUID } from 'node:crypto';
import { ollamaChat } from './ollama.js';
import { makeTools, ToolError } from './tools.js';
import { buildContext, serialize, prefixReuse } from './history.js';

export const AGENT_NAME = 'repo-scout';

export const VARIANTS = {
  // First draft: whole-file reads, full history.
  naive: { readMode: 'whole', history: { kind: 'full' } },
  // The "token diet": same tools, sliding window over the history.
  diet: { readMode: 'whole', history: { kind: 'window', keep: 4 } },
  // The fix: append-only history, but tools that cannot flood the context.
  fixed: { readMode: 'ranged', history: { kind: 'full' } },
};

export const SYSTEM_PROMPT = [
  'You answer questions about the source code of the repository you can see through tools.',
  'Use grep to find where things are, then read only what you need.',
  'When you know the answer, reply with a short final answer that names the file path (for example lib/foo.js) and the exact identifier or value.',
].join(' ');

const CHARS_PER_TOKEN_GUESS = 4; // only for the estimate attribute below; real token counts come from Ollama

const toParts = (m) => {
  if (m.role === 'tool') return { role: 'tool', parts: [{ type: 'tool_call_response', id: m.tool_call_id, name: m.tool_name, content: m.content }] };
  const parts = [];
  if (m.thinking) parts.push({ type: 'reasoning', content: m.thinking });
  if (m.content) parts.push({ type: 'text', content: m.content });
  for (const tc of m.tool_calls || []) parts.push({ type: 'tool_call', id: tc.id, name: tc.function?.name, arguments: tc.function?.arguments });
  return { role: m.role, parts };
};

export async function runAgent({
  question,
  questionId = 'adhoc',
  variant = 'fixed',
  corpusDir,
  model = process.env.MODEL || 'gpt-oss:20b',
  think = 'low',
  maxSteps = 14,
  // Appended to the system prompt. A fresh value per run keeps Ollama from serving a repeated
  // prompt from an earlier identical run, which made repeat runs look faster than first runs.
  cacheSalt = '',
  chat = ollamaChat,
}) {
  const system = cacheSalt ? `${SYSTEM_PROMPT}\n(run ${cacheSalt})` : SYSTEM_PROMPT;
  const cfg = VARIANTS[variant];
  if (!cfg) throw new Error(`unknown variant ${variant}`);
  const tools = makeTools(corpusDir, { readMode: cfg.readMode });
  const runId = randomUUID();
  const common = { 'gen_ai.agent.name': AGENT_NAME, 'cache_cliff.variant': variant, 'cache_cliff.question_id': questionId };

  return Sentry.startNewTrace(() =>
    Sentry.withIsolationScope(async (scope) => {
      scope.setTag('variant', variant);
      scope.setTag('question_id', questionId);
      Sentry.setConversationId?.(`${variant}-${questionId}-${runId.slice(0, 8)}`);

      return Sentry.startSpan(
        {
          op: 'gen_ai.invoke_agent',
          name: `invoke_agent ${AGENT_NAME}`,
          attributes: {
            ...common,
            'gen_ai.operation.name': 'invoke_agent',
            'gen_ai.request.model': model,
            'gen_ai.provider.name': 'ollama',
            'gen_ai.system_instructions': system,
            'gen_ai.tool.definitions': JSON.stringify(tools.defs.map(({ name, description }) => ({ name, description }))),
            'gen_ai.input.messages': JSON.stringify([{ role: 'user', parts: [{ type: 'text', content: question }] }]),
          },
        },
        async (agentSpan) => {
          const messages = [
            { role: 'system', content: system },
            { role: 'user', content: question },
          ];
          const stats = { steps: 0, nudges: 0, toolCalls: 0, toolErrors: 0, inputTokens: 0, outputTokens: 0, promptEvalMs: 0, modelMs: 0, loadMs: 0 };
          const calls = [];
          const errors = [];
          let prevSerialized = null;
          let answer = null;
          let stopReason = 'step_limit';
          const t0 = performance.now();

          for (let step = 1; step <= maxSteps; step++) {
            stats.steps = step;
            const context = buildContext(messages, cfg.history);
            const ser = serialize(context);
            const reuse = prefixReuse(prevSerialized, ser);
            prevSerialized = ser;

            const res = await Sentry.startSpan(
              {
                op: 'gen_ai.chat',
                name: `chat ${model}`,
                attributes: {
                  ...common,
                  'gen_ai.operation.name': 'chat',
                  'gen_ai.provider.name': 'ollama',
                  'gen_ai.request.model': model,
                  'gen_ai.request.temperature': 0,
                  'gen_ai.request.reasoning.level': think,
                  'gen_ai.system_instructions': system,
                  'gen_ai.input.messages': JSON.stringify(context.slice(1).map(toParts)),
                  'cache_cliff.step': step,
                  'cache_cliff.context_messages': context.length,
                  'cache_cliff.prev_prompt_reused': Number(reuse.prevReused.toFixed(3)),
                  'cache_cliff.new_prompt_tokens_est': Math.round(reuse.newChars / CHARS_PER_TOKEN_GUESS),
                },
              },
              async (span) => {
                const r = await chat({ model, messages: context, tools: tools.schema, think });
                span.setAttributes({
                  'gen_ai.response.model': r.model,
                  'gen_ai.response.finish_reasons': JSON.stringify([r.doneReason]),
                  'gen_ai.output.messages': JSON.stringify([toParts(r.message)]),
                  'gen_ai.usage.input_tokens': r.inputTokens,
                  'gen_ai.usage.output_tokens': r.outputTokens,
                  'gen_ai.usage.total_tokens': r.inputTokens + r.outputTokens,
                  'cache_cliff.prompt_eval_ms': r.promptEvalMs,
                  'cache_cliff.eval_ms': r.evalMs,
                  'cache_cliff.load_ms': r.loadMs,
                });
                return r;
              },
            );

            stats.inputTokens += res.inputTokens;
            stats.outputTokens += res.outputTokens;
            stats.promptEvalMs += res.promptEvalMs;
            stats.modelMs += res.wallMs;
            stats.loadMs += res.loadMs;
            calls.push({ step, inputTokens: res.inputTokens, outputTokens: res.outputTokens, promptEvalMs: res.promptEvalMs, wallMs: res.wallMs, loadMs: res.loadMs, prevReused: Number(reuse.prevReused.toFixed(3)), newTokensEst: Math.round(reuse.newChars / CHARS_PER_TOKEN_GUESS) });

            const msg = res.message;
            const toolCalls = msg.tool_calls || [];
            messages.push({ role: 'assistant', content: msg.content || '', thinking: msg.thinking, tool_calls: toolCalls.length ? toolCalls : undefined });

            if (toolCalls.length === 0) {
              answer = (msg.content || '').trim();
              if (!answer && stats.nudges < 1) {
                // gpt-oss sometimes spends its turn thinking and returns no text and no tool call.
                // One nudge recovers it; a second empty turn is reported as a failure.
                stats.nudges++;
                messages.push({ role: 'user', content: 'You returned no answer. Call a tool, or give the final answer now.' });
                continue;
              }
              stopReason = answer ? 'answered' : 'empty_answer';
              break;
            }

            for (const [i, tc] of toolCalls.entries()) {
              const name = tc.function?.name;
              const args = tc.function?.arguments ?? {};
              const id = tc.id || `call_${step}_${i}`;
              stats.toolCalls++;
              const output = await Sentry.startSpan(
                {
                  op: 'gen_ai.execute_tool',
                  name: `execute_tool ${name}`,
                  attributes: {
                    ...common,
                    'gen_ai.operation.name': 'execute_tool',
                    'gen_ai.tool.name': String(name),
                    'gen_ai.tool.description': tools.byName[name]?.description ?? 'unknown tool',
                    'gen_ai.tool.call.arguments': JSON.stringify(args),
                    'cache_cliff.step': step,
                  },
                },
                async (span) => {
                  try {
                    const tool = tools.byName[name];
                    if (!tool) throw new ToolError(`unknown tool: ${name}`);
                    const out = tool.run(args);
                    span.setAttributes({ 'gen_ai.tool.call.result': out, 'cache_cliff.result_chars': out.length });
                    return out;
                  } catch (err) {
                    stats.toolErrors++;
                    errors.push({ step, tool: String(name), args, message: err.message });
                    span.setStatus({ code: 2, message: 'internal_error' });
                    span.setAttribute('error.type', err.name || 'Error');
                    span.setAttribute('gen_ai.tool.call.result', `ERROR: ${err.message}`);
                    return `ERROR: ${err.message}`;
                  }
                },
              );
              messages.push({ role: 'tool', tool_name: name, tool_call_id: id, content: output });
            }
          }

          const wallMs = Math.round(performance.now() - t0);
          agentSpan.setAttributes({
            'gen_ai.usage.input_tokens': stats.inputTokens,
            'gen_ai.usage.output_tokens': stats.outputTokens,
            'gen_ai.usage.total_tokens': stats.inputTokens + stats.outputTokens,
            'gen_ai.output.messages': JSON.stringify([{ role: 'assistant', parts: [{ type: 'text', content: answer ?? `(no answer: ${stopReason})` }] }]),
            'cache_cliff.stop_reason': stopReason,
            'cache_cliff.steps': stats.steps,
            'cache_cliff.tool_errors': stats.toolErrors,
            'cache_cliff.nudges': stats.nudges,
            'cache_cliff.prompt_eval_ms_total': stats.promptEvalMs,
          });
          if (stopReason !== 'answered') agentSpan.setStatus({ code: 2, message: stopReason });

          return { runId, variant, questionId, question, answer, stopReason, wallMs, ...stats, calls, errors };
        },
      );
    }),
  );
}
