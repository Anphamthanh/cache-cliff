# 54 runs from results/runs.jsonl (model gpt-oss:20b)

| variant | runs | correct | median wall s | mean wall s | mean input tokens / run | mean prefill s / run | prefill ms per 1k input tokens | tool errors | step-limit stops |
|---|---|---|---|---|---|---|---|---|---|
| naive | 18 | 15/18 | 20.6 | 23.4 | 15608 | 16.8 | 1075 | 29 | 0 |
| diet | 18 | 18/18 | 23.1 | 24.0 | 11413 | 17.8 | 1561 | 30 | 0 |
| fixed | 18 | 16/18 | 9.0 | 8.8 | 5671 | 3.0 | 528 | 23 | 0 |

| model calls (step 2+) | calls | median input tokens | median est. new tokens | median prefill ms | median prefill ms per 1k input tokens |
|---|---|---|---|---|---|
| prefix kept (append-only, reuse = 1.0) | 201 | 962 | 159 | 385 | 587 |
| prefix broken (reuse < 0.5) | 38 | 5010 | 3744 | 8546 | 1545 |

| question | naive wall s (in tok) | diet wall s (in tok) | fixed wall s (in tok) |
|---|---|---|---|
| query-parser | 20.2 (13059) | 23.9 (11067) | 6.9 (2657) |
| trust-proxy | 17.4 (9465) | 18.9 (8742) | 10.1 (8501) |
| etag-fn | 26.2 (13572) ✗2 | 28.1 (12882) | 9.0 (5182) |
| subdomain-offset | 36.0 (31405) | 42.3 (21044) | 14.6 (14205) |
| jsonp-name | 36.0 (28455) ✗1 | 17.3 (8424) | 2.7 (676) ✗2 |
| powered-by | 14.5 (6966) | 15.8 (6901) | 6.6 (2098) |

## Controlled replay: same 6 file reads, full history vs sliding window

| pass | policy | input tokens (sum of 6 calls) | prefill s (sum) | step 6 input tokens | step 6 prefill s |
|---|---|---|---|---|---|
| 1 | full | 54226 | 49.6 | 23158 | 23.4 |
| 2 | window | 37898 | 66.2 | 14404 | 27.1 |
| 3 | full | 54226 | 49.9 | 23158 | 23.2 |
| 4 | window | 37898 | 66.7 | 14404 | 27.3 |
