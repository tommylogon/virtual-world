---
title: Direct Per-Verb Affordance Tool Calling Findings (task-1021)
tags: [agent, tool-calling, action-tiers, local-llm, prompting, memory]
updated: 2026-11-28
---

# Direct Per-Verb Affordance Tool Calling Findings (task-1021)

Measured live across Z.ai `glm-4.7`, `qwen3.8-9b-distill`, `lfm3-1.7b-heretic-abliterated`, and `lfm3-vl-2b` on `data/scenarios/mansion.json` via `prototypes/test_agentic_tier_tools.py` and shipped in `engine/agent/tier_tools.py` (`task-1021`, commit `77fdb044`).

## Key Lessons

1. **Direct per-verb tools beat generic tier wrappers on every model size:**
   - Generic wrappers (`do_free(action)`, `do_minor(action)`, `do_major(action)`) leaked major verbs on small local models (`lfm3-vl-2b`, `qwen3.8-9b-distill`) because local decoders do not hard-enforce JSON-schema argument enums.
   - Direct per-verb tools (`examine`, `take`, `drink`, `eat`, `approach`, `go`, `search`, `speak`, `recall`, `look`, `plan`) dropped local unaffordable attempts to **0/22** with **0 grounding errors**, and ran **2.3x faster** than 5-step 1-shot JSON on `glm-4.7` (`37.41s` vs `84.70s` combined for Elena + Miki).
   - Keeping a single multi-round thread inside a turn unlocks KV-cache prefix reuse (`1.4s-5.6s` per follow-up round) and eliminates stateless `plan -> plan -> plan` amnesia loops.

2. **Five non-negotiable guardrails:**
   - **Zero-JSON prompt** (`build_tool_turn_messages` in `engine/agent/prompt_builder/turn_prompts.py`): any legacy JSON schema cue (`inner_monologue`, `=== JSON RULES ===`) causes small models to dump JSON text instead of emitting native `tool_calls`.
   - **Dynamic per-round pruning:** drop major verbs when `major == 0`, drop minor verbs when `minor == 0 and major == 0`, drop `plan`/`look` after first use in the turn.
   - **Real graph inventory grounding:** carried items live on `carrying` edges (`_carried_names(world, player)`), not a `player.inventory` list.
   - **Mandatory server-side `action_tiers.apply_action_gate`:** models can occasionally invoke a tool name from earlier conversation history even after it was removed from `tools`.
   - **Omit `max_tokens` (`0` = Auto):** small hard caps like `360` starve reasoning models (`glm-4.7`) inside hidden reasoning tokens before `tool_calls` are emitted. Also strip stray `</think>` tags and normalize literal `"null"`/`"none"` args.

3. **Interpreter Mode (`task-943`)** is not needed for tool-capable models; keep it specifically as the opt-in bridge for non-tool-calling RP fine-tunes (`dans-personalityengine-12b`, `etherealaurora-12b`, `violet_twilight-v0.2`).

## Links
- [[engine/agent/tier_tools.py]]
- [[engine/agent/runner.py]]
- [[engine/agent/prompt_builder/turn_prompts.py]]
- [[prototypes/test_agentic_tier_tools.py]]
