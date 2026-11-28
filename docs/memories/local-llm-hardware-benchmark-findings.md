---
title: Local LLM Hardware Benchmark & Model Mix Findings
tags: [local-llm, benchmark, lmstudio, performance, memory]
updated: 2026-11-28
---

# Local LLM Hardware Benchmark & Model Mix Findings

Aggregated from 260 local runs across 108 models in `data/model_bench/runs/` plus live LM Studio tier-tool testing.

## Local Hardware Winners

- **Best local all-rounder Actor:** `qwen3.8-9b-distill` (`24.1 tok/s`, `100%` JSON, `100%` checks across 3 bench runs; `20-28s` for 4 chained tool rounds with `0` unaffordable / `0` grounding errors).
- **Best fast local Worker (Memory Intermediator / Action Interpreter):** `google/gemma-4-e2b` (`70.4 tok/s`, `100%` JSON across 7 runs, `80%` checks), `google/gemma-4-e4b` (`30.1 tok/s`, `100%` JSON), `qwen/qwen3-vl-4b` (`20.8 tok/s`, `100%` JSON).
- **Best tiny tool-calling LFM 3 models:** `lfm3-1.7b-heretic-abliterated` and `lfm3-vl-2b` (both achieved `0` unaffordable and `0` grounding errors with Direct Per-Verb Tools + zero-JSON prompt; `8-26s` for 2-4 rounds).
- **Best local RP-prose 12B fine-tunes (non-tool-calling, pair with Interpreter Mode):** `violet_twilight-v0.2` (`8.4 tok/s`), `mn-grand-gutenberg-lyra4-lyra-12b-darkness` (`5.4 tok/s`), `dans-personalityengine-v1.1.0-12b` (`5.2 tok/s`), `etherealaurora-12b-v3` (`4.2 tok/s`).
- **Avoid on current VRAM:** 24B-32B dense local models (e.g. `glm-4-32b-0414` at `1.8 tok/s` / `103s` spills VRAM) and uncapped reasoning micro-models (`qwen3.5-0.8b`, `qwen3.5-2b`, `s1-mini`) that hit `max_tokens` inside thinking blocks.

## Operational Rule
Always unload local LM Studio chat models (`lms unload <id>`) immediately after automated tests or benchmarks so VRAM is freed for the user.

## Links
- [[data/model_bench/model_registry.json]]
- [[routes/benchmark.py]]
