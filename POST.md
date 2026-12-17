---
title: I trimmed my agent's history to save tokens. Sentry showed it got slower.
published: false
tags: devchallenge, sentrychallenge, ai, observability
---

*This is a submission for the [Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02)*

## What I Built

**repo-scout** is a small code question agent: you ask "which function turns the `trust proxy` setting into a
function, and where is it defined?" and it answers with the function name and file after searching a repository with
three tools: `list_files`, `grep` and `read_file`.

* **Model:** `gpt-oss:20b`, open weights, running locally on Ollama on one Apple Silicon laptop. No API bill.
* **Harness:** about 200 lines of plain Node.js, no framework, so every span is one I placed by hand.
* **Corpus:** `expressjs/express` pinned at `v5.1.0`, with six questions whose answers I checked against the source.

I built three versions of the same agent to test a common piece of advice: "your agent re-sends its whole history
every turn, so trim it to save tokens."

| variant | `read_file` | history sent each turn |
|---|---|---|
| `naive` | whole file | everything, append-only |
| `diet` | whole file | system + question + the last 4 messages |
| `fixed` | a line range, at most 80 lines | everything, append-only |

The short version of what the traces showed: the `diet` sends fewer tokens, but on a local model each of those tokens
costs more, because cutting the front of the history throws away the model's prompt cache. The fix that actually worked
was the boring one: keep history append-only and make the tools return less.

I built this with AI coding tools (Claude Code wrote most of the code under my direction). The measurements below are
from my machine and the scripts in the repo; I describe how each number was produced so you can rerun them.

## Demo

[![Demo video: one question end to end, then the same run in Sentry](https://raw.githubusercontent.com/Anphamthanh/cache-cliff/main/media/01-overview.png)](https://github.com/Anphamthanh/cache-cliff/blob/main/media/demo.mp4)

[Watch the 44 second demo video](https://github.com/Anphamthanh/cache-cliff/blob/main/media/demo.mp4)

The video runs one question end to end in the terminal, then shows the same run in Sentry (its Agent Activity
timeline and its conversation), followed by the benchmark views below.

## Code

{% embed https://github.com/Anphamthanh/cache-cliff %}

`npm run corpus`, set `SENTRY_DSN`, then `npm run bench` and `npm run probe`. `npm run report` rebuilds every table in
this post from the raw JSONL. `npm test` checks the instrumentation itself (below).

## How I Traced My Agent with Sentry

I used `@sentry/node` 11.27 with **manual Agent Tracing spans**, following the
[manual instrumentation guide](https://docs.sentry.io/platforms/javascript/guides/node/tracing/instrumentation/ai-agents-module/).
Ollama's native `/api/chat` is not covered by an automatic integration, and I wanted fields the integrations do not
record anyway.

```
gen_ai.invoke_agent  "invoke_agent repo-scout"           one per question, own trace + conversation id
 ├─ gen_ai.chat        "chat gpt-oss:20b"                  one per model call: messages, tokens, timings
 ├─ gen_ai.execute_tool "execute_tool grep"                arguments + result, error status on failure
 ├─ gen_ai.chat
 ├─ gen_ai.execute_tool "execute_tool read_file"
 └─ ...
```

* **Model calls:** each `gen_ai.chat` span sets `gen_ai.request.model`, `gen_ai.response.model`,
  `gen_ai.provider.name = ollama`, `gen_ai.input.messages` and `gen_ai.output.messages` (in the parts format, including
  the model's tool calls), and `gen_ai.usage.input_tokens` / `output_tokens` / `total_tokens` from Ollama's
  `prompt_eval_count` and `eval_count`. These feed the Models tab of the AI Agents dashboard.
* **Tool calls:** each `gen_ai.execute_tool` span sets `gen_ai.tool.name`, `gen_ai.tool.call.arguments` and
  `gen_ai.tool.call.result`. When a tool throws (missing file, bad regex, no line range), the span gets error status and
  `error.type`, so the Tools tab shows an error rate per tool.
* **Conversations:** `Sentry.setConversationId()` inside a fresh isolation scope per run, so each question is one
  conversation named after its variant.
* **The part the standard attributes cannot show.** Ollama reports `prompt_eval_count` as the full prompt even when
  most of it came from the KV cache, so token counts alone look the same whether the cache hit or not. The cache shows up
  only in time. So every chat span also carries:

| attribute | what it is |
|---|---|
| `cache_cliff.prompt_eval_ms` | Ollama's `prompt_eval_duration`: time spent reading the prompt |
| `cache_cliff.prev_prompt_reused` | share of the previous request that this one repeats from the first byte (1.0 = append-only) |
| `cache_cliff.new_prompt_tokens_est` | rough size of the part after that shared prefix |
| `cache_cliff.variant`, `.question_id`, `.step` | for grouping in Explore |

`npm test` starts a throwaway HTTP server, points the real Sentry SDK at it, runs the agent against a scripted fake
model, and asserts on the envelopes: all three span ops, token usage, tool arguments, a failed tool span with error
status, and the cache attributes. That is how I know the spans are shaped right before any of them reach Sentry.

## What the Traces Showed

### 1. How the agent performs

All numbers: `gpt-oss:20b`, `think: low`, temperature 0, same machine, variants interleaved so none of them gets a
warmer machine. 6 questions x 3 variants x 3 repeats = 54 runs. Wall time is per question.

| | `naive` | `diet` | `fixed` |
|---|---|---|---|
| correct answers | 15/18 | 18/18 | 16/18 |
| mean input tokens per question | 15,608 | 11,413 (27% fewer) | 5,671 (64% fewer) |
| mean prefill time per question | 16.8 s | 17.8 s (6% more) | 3.0 s (82% less) |
| prefill ms per 1,000 input tokens | 1,075 | 1,561 (45% more) | 528 |
| median wall time per question | 20.6 s | 23.1 s | 9.0 s |
| failed tool calls | 29 | 30 | 23 |

```
input tokens   naive  ████████████████████ 15.6k
               diet   ███████████████ 11.4k
               fixed  ███████ 5.7k
prefill time   naive  ███████████████████ 16.8 s
               diet   ████████████████████ 17.8 s
               fixed  ███ 3.0 s
```

Cost is $0 in dollars because the model is local (Sentry's Estimated Cost widget prices `gpt-oss:20b` at hosted rates
and comes to a few cents for the whole benchmark), so the budget that matters is time, and most of that time is
**prefill**: the model reading the prompt before it writes anything. That is `cache_cliff.prompt_eval_ms`.

### 2. What went wrong

The `diet` did what diets do to token counts: 27% fewer input tokens per question. It did nothing for time: 6% *more*
prefill, and a slower median question. Per token, it became the most expensive of the three. (It was not dumber: it
got all 18 answers right. It was just slower.)

The custom attribute explained it. Once the window was full and started dropping messages (step 4 onward),
`cache_cliff.prev_prompt_reused` on `diet` calls fell from 1.0 to 0.6 at best, and under 0.2 on 35 of those 50 calls
(0.03 by step 8): each request shared little with the previous one from the first byte, because the sliding window
drops the oldest message and everything after it shifts. Ollama keeps a KV cache of the previous prompt and only
computes the part after the longest shared prefix. Append-only history (`naive`, `fixed`) keeps that prefix at 1.0, so
each turn pays only for the new tool output. The `diet` paid for most of its prompt, every turn.

The agent benchmark mixes this with a second effect: trimming history also changes what the model decides to do next,
so `diet` and `naive` runs take different paths. To isolate the cache, I wrote a controlled replay (`npm run probe`):
the same six real files from Express read one by one, sent turn by turn once with full history and once with the
4-message window. Same messages, same model, only the history policy differs. I ran it twice:

| pass | history | input tokens, sum of 6 calls | prefill time, sum |
|---|---|---|---|
| 1 | full, append-only | 54,226 | 49.6 s |
| 2 | sliding window | 37,898 (30% fewer) | 66.2 s (33% more) |
| 3 | full, append-only | 54,226 | 49.9 s |
| 4 | sliding window | 37,898 | 66.7 s |

```
input tokens   full    ███████████████████████████ 54.2k
               window  ███████████████████ 37.9k
prefill time   full    ███████████████████████████ 49.6 s
               window  ████████████████████████████████████ 66.2 s
```

Fewer tokens, more time. If you only watch `input_tokens`, the diet looks like a win.

The benchmark shows the same thing one model call at a time. Across all 54 runs, the 201 calls after step 1 that kept
the prefix (`prev_prompt_reused` = 1) had a median prefill of 0.39 s. The 38 calls that broke it (reuse under 0.5) had
a median of 8.5 s, about 1.5 s per 1,000 tokens against 0.6 s for the kept-prefix calls.

**The trap that almost made me publish the opposite.** My first full benchmark said the `diet` was twice as fast as
`naive`. Splitting it by repeat showed why: the `diet` got faster on every repeat (123 s, 43 s, 23 s of total prefill)
while `naive` and `fixed` stayed flat. With temperature 0, a repeat sends byte-identical prompts, and Ollama was serving
the `diet`'s repeated prompts from cache, something it cannot do for a request it has never seen. A second run of the
same benchmark, with that cache still warm, put the `diet` at 3.1 s of prefill per question. Every number in this post
comes from a later run where each question gets a unique tag in its system prompt (`cacheSalt` in the code), so no run
can borrow cache from an earlier identical run. The two contaminated runs are kept in the repo
(`results/runs-v1-before-nudge.jsonl`, `results/runs-v2-warm-cache.jsonl`). So is a salted run I did before the Sentry
project existed (`results/runs-v3-no-sentry.jsonl`): there the `diet` cut tokens by 36% and prefill by 7%; in the
traced run above it cut tokens by 27% and added 6% of prefill. Either way, a third fewer tokens bought about nothing.

### 3. How I fixed it

The tokens were never the history's fault. They came from `read_file` returning whole files (Express's
`lib/response.js` is about 9,000 tokens) into a history that then carried them forever. So `fixed`:

* keeps history append-only, so `prev_prompt_reused` stays 1.0 and prefill only pays for what is new;
* makes `read_file` require `start_line` and `end_line` (at most 80 lines), and caps `grep` at 25 hits, so the model
  greps first and reads a window.

Result, same 18 questions: 64% fewer input tokens than `naive`, 82% less prefill, a median question in 9.0 s instead of
20.6 s, and 16/18 correct against `naive`'s 15/18. Its two misses are the same question (`jsonp-name`), where `gpt-oss`
returned an empty turn twice in a row, even after the nudge described below; `naive` hit the same empty turn once.
`naive`'s other two misses name `lib/application.js` (where the `etag fn` setting is defined) instead of
`lib/response.js` (where `res.send` reads it); my question was ambiguous enough that I count that as my grading being
strict, not the model being wrong.

**What I got wrong along the way.** My first `diet` elided old tool outputs instead of dropping messages. That barely
moved the cache, so it would have "proved" nothing. My first reuse metric divided the shared prefix by the new prompt
length, which makes append-only history look like a partial miss; the version above divides by the previous prompt. I
also found a grading bug: the model writes `X‑Powered‑By` with non-breaking hyphens, which my regex rejected, so a
correct answer counted as wrong until I normalized dashes. And `gpt-oss` sometimes returns an empty turn with no text
and no tool call; the trace showed it as a one-step run with zero output, and the agent now nudges once before giving up.

**Limits.** One machine, one model, one runtime. Hosted APIs with explicit prompt caching price this differently (a
cache hit there is a discount, so the lesson is the same direction, but the size differs). Three repeats per cell is
enough to see a 30% effect, not a 5% one.

## Traces and Screenshots

**AI Agents dashboard, Overview,** filtered to `repo-scout` over the benchmark window: the 54 runs made 305 model
calls, used 600,624 tokens and called tools 248 times.

![AI Agents Overview dashboard: agent runs, estimated cost, duration, LLM calls, tokens and tool calls](https://raw.githubusercontent.com/Anphamthanh/cache-cliff/main/media/01-overview.png)

**One `diet` run, Agent Activity timeline** (question `subdomain-offset`, 8 model calls, 42.3 s). The last chat span
reads 10K tokens in 18.7 s; its attributes show `cache_cliff.prev_prompt_reused` = 0.028 and `prompt_eval_ms` = 17,642.

![Diet trace: last chat span selected, prev_prompt_reused 0.028, prompt_eval_ms 17642](https://raw.githubusercontent.com/Anphamthanh/cache-cliff/main/media/02-diet-trace.png)

**The same question, `fixed` variant:** 5 model calls, 9.0 s for the whole run. The last chat span reads 1.5K tokens in
2.4 s, with `prev_prompt_reused` = 1 and `prompt_eval_ms` = 839.

![Fixed trace: last chat span selected, prev_prompt_reused 1, prompt_eval_ms 839](https://raw.githubusercontent.com/Anphamthanh/cache-cliff/main/media/03-fixed-trace.png)

**Explore > Traces:** `span.op:gen_ai.chat`, grouped by `cache_cliff.variant`. Average prefill per model call: `diet`
3,084 ms, `naive` 2,904 ms, `fixed` 556 ms. Average input tokens per call: 1.9K, 2.7K, 1K. The `diet` sends fewer
tokens per call than `naive` and pays more for them.

![Explore: avg prompt_eval_ms and avg input tokens per chat span, grouped by variant](https://raw.githubusercontent.com/Anphamthanh/cache-cliff/main/media/04-explore.png)

**Tools dashboard:** `grep` failed on 67 of 153 calls, `list_files` on 15 of 30, `read_file` never (see Bonus).

![AI Agents Tool Details: calls and errors per tool](https://raw.githubusercontent.com/Anphamthanh/cache-cliff/main/media/05-tools.png)

## Bonus

* **Conversations:** every run is its own conversation (`<variant>-<question>-<id>`). Reading a `diet` conversation
  next to the `naive` one for the same question is the quickest way to see what the window took away: the model's
  later turns no longer include the file contents it read at the start. Sentry also gives each conversation a
  readable title from its first question.

  ![Agents page, Conversations tab: one row per run with title, messages, errors and tools](https://raw.githubusercontent.com/Anphamthanh/cache-cliff/main/media/06-conversations.png)
* **Wasted tokens:** whole-file reads were the waste. In the replay, one read of `lib/response.js` adds about 9,000
  input tokens to every later call in an append-only history.
* **Broken tool calls:** failed `execute_tool` spans carry the arguments that failed, and grouping them by error message
  found a bug in my tool, not in the model. Of 82 failed tool calls in the traced run, 70 were rejected with "path is
  required" (55 `grep`, 15 `list_files`): the model searches without saying where, expecting the repository root, and my
  tools refused.
  Another 12 were `grep` on a `src/` folder that Express does not have. The fix is to default the path to the repository
  root; I left it out of the measured code so all three variants pay the same tax, and it is the next change.
