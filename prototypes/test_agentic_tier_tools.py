"""Standalone prototype: dynamic tier-gated tool-calling turn loop for VirtualWorld.

Tests replacing (or augmenting) single-shot JSON turn responses with a Commons-style
multi-round tool-calling loop where `do_free` / `do_minor` / `do_major` tools are
dynamically generated from `Player.action_points` + `engine.mosiac.choices(player)`
before each round. When a tier has 0 affordable slots left, its tool is omitted
from the schema so the model cannot call an unaffordable action.

Runs completely standalone against `VirtualWorld` without touching the live browser
turn loop.

Usage:
    python prototypes/test_agentic_tier_tools.py --mock
    python prototypes/test_agentic_tier_tools.py --model <lmstudio-model-id> --turns 2
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from engine import action_tiers
from engine.agent.prompt_builder.character_state import build_character_state
from engine.agent.prompt_builder.room_context import build_room_context
from engine.memory_retrieval import retrieve_associative_memories
from engine.mosiac import choices as tier_choices
from engine.scene_snapshot import build_scene
from virtual_world_engine import VirtualWorld


def _load_scenario(path: Path) -> Tuple[Any, VirtualWorld]:
    from app import create_app

    app = create_app()
    app.config["TESTING"] = True
    world = VirtualWorld()
    data = json.loads(path.read_text(encoding="utf-8"))
    world.load_from_dict(data)
    app.world = world
    return app, world


def _scene_summary_hint(world: VirtualWorld, char_name: str) -> str:
    try:
        sc = build_scene(world, char_name)
    except Exception:
        return ""
    items = [str(i.get("name", "")) for i in (sc.get("items") or []) if i.get("name")]
    ways = [
        f"{w.get('direction') or w.get('name')} ({w.get('name')})"
        for w in (sc.get("ways") or [])
        if w.get("name") or w.get("direction")
    ]
    people = [str(p.get("name", "")) for p in (sc.get("people") or []) if p.get("name")]
    bits = []
    if items:
        bits.append("Visible items: " + ", ".join(items[:12]))
    if ways:
        bits.append("Exits/ways: " + ", ".join(ways[:8]))
    if people:
        bits.append("People here: " + ", ".join(people[:8]))
    return " | ".join(bits)


def build_direct_verb_tools(
    world: VirtualWorld,
    player: Any,
    used_this_turn: Optional[set] = None,
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    """Build direct per-verb tools strictly filtered by remaining action_points and room context.

    Eliminates generic tier wrappers (`do_free(action)`) so small local models cannot
    smuggle a major verb like `examine` into a free wrapper once major slots hit 0.
    """
    used = used_this_turn or set()
    slots = dict(getattr(player, "action_points", None) or action_tiers.DEFAULT_BUDGET)
    can_free = slots.get("free", 0) > 0
    can_minor = slots.get("minor", 0) > 0 or slots.get("major", 0) > 0
    can_major = slots.get("major", 0) > 0

    try:
        sc = build_scene(world, player.name)
    except Exception:
        sc = {}

    room_items = [str(i.get("name", "")) for i in (sc.get("items") or []) if i.get("name")]
    ways = [
        str(w.get("direction") or w.get("name") or "")
        for w in (sc.get("ways") or [])
        if w.get("direction") or w.get("name")
    ]
    people = [str(p.get("name", "")) for p in (sc.get("people") or []) if p.get("name")]
    inv_items = [str(getattr(i, "name", i)) for i in (getattr(player, "inventory", None) or [])]

    all_targets = list(dict.fromkeys(room_items + ways + people))
    target_hint = ", ".join(all_targets[:14]) if all_targets else "anything nearby"
    item_hint = ", ".join(room_items[:12]) if room_items else "visible room items"
    inv_hint = ", ".join(inv_items[:10]) if inv_items else "your carried items"
    exit_hint = ", ".join(ways[:8]) if ways else "available exits"

    tools: List[Dict[str, Any]] = []

    # ── ALWAYS / FREE ──
    tools.append({
        "type": "function",
        "function": {
            "name": "speak",
            "description": "[FREE] Speak aloud or whisper to someone present.",
            "parameters": {
                "type": "object",
                "properties": {
                    "text": {"type": "string", "description": "Spoken words (no surrounding quotes)."},
                    "volume": {"type": "string", "enum": ["whisper", "say", "shout", "scream"]},
                    "tone": {"type": "string", "enum": ["normal", "warm", "teasing", "sarcastic", "cold", "hostile", "serious", "apologetic", "guarded"]},
                    "target": {"type": "string", "description": "Optional listener name for directed whisper."},
                },
                "required": ["text"],
                "additionalProperties": False,
            },
        },
    })

    tools.append({
        "type": "function",
        "function": {
            "name": "recall",
            "description": "[FREE] Search your memories for a person, place, or topic.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "What you are trying to remember."},
                },
                "required": ["query"],
                "additionalProperties": False,
            },
        },
    })

    if can_free and "look" not in used:
        tools.append({
            "type": "function",
            "function": {
                "name": "look",
                "description": f"[FREE] Glance around the room or at something ({target_hint}).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "target": {"type": "string", "description": "Optional target to glance at."},
                    },
                    "additionalProperties": False,
                },
            },
        })

    if can_free and "plan" not in used:
        tools.append({
            "type": "function",
            "function": {
                "name": "plan",
                "description": "[FREE] Form or update your short-term plan (once per turn).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "goal": {"type": "string", "description": "Concise plan for your next steps."},
                    },
                    "required": ["goal"],
                    "additionalProperties": False,
                },
            },
        })

    # ── MINOR (only offered when minor > 0 or major > 0) ──
    if can_minor:
        tools.append({
            "type": "function",
            "function": {
                "name": "approach",
                "description": f"[MINOR] Walk up to a target ({target_hint}).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "target": {"type": "string", "description": f"One of: {target_hint}"},
                    },
                    "required": ["target"],
                    "additionalProperties": False,
                },
            },
        })
        if inv_items or room_items:
            tools.append({
                "type": "function",
                "function": {
                    "name": "drink",
                    "description": f"[MINOR] Drink a beverage you carry or see ({inv_hint}).",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "item": {"type": "string", "description": f"Drink item (e.g. {inv_hint})."},
                        },
                        "required": ["item"],
                        "additionalProperties": False,
                    },
                },
            })
            tools.append({
                "type": "function",
                "function": {
                    "name": "eat",
                    "description": f"[MINOR] Eat food you carry or see ({inv_hint}).",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "item": {"type": "string", "description": f"Food item (e.g. {inv_hint})."},
                        },
                        "required": ["item"],
                        "additionalProperties": False,
                    },
                },
            })
        if inv_items:
            tools.append({
                "type": "function",
                "function": {
                    "name": "use",
                    "description": f"[MINOR] Use an item you carry ({inv_hint}), optionally on a target.",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "item": {"type": "string", "description": f"Item from: {inv_hint}"},
                            "target": {"type": "string", "description": f"Optional target ({target_hint})."},
                        },
                        "required": ["item"],
                        "additionalProperties": False,
                    },
                },
            })

    # ── MAJOR (only offered when major > 0) ──
    if can_major:
        tools.append({
            "type": "function",
            "function": {
                "name": "examine",
                "description": f"[MAJOR] Closely inspect an item, exit, or person ({target_hint}).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "target": {"type": "string", "description": f"One of: {target_hint}"},
                    },
                    "required": ["target"],
                    "additionalProperties": False,
                },
            },
        })
        if room_items:
            tools.append({
                "type": "function",
                "function": {
                    "name": "take",
                    "description": f"[MAJOR] Pick up an item from the room ({item_hint}).",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "item": {"type": "string", "description": f"Room item: {item_hint}"},
                        },
                        "required": ["item"],
                        "additionalProperties": False,
                    },
                },
            })
        if ways:
            tools.append({
                "type": "function",
                "function": {
                    "name": "go",
                    "description": f"[MAJOR] Move through an exit ({exit_hint}).",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "direction": {"type": "string", "description": f"Exit direction/name: {exit_hint}"},
                        },
                        "required": ["direction"],
                        "additionalProperties": False,
                    },
                },
            })
        tools.append({
            "type": "function",
            "function": {
                "name": "search",
                "description": "[MAJOR] Thoroughly search the current room for hidden items or clues.",
                "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
            },
        })

    return tools, slots


def build_tier_tools(world: VirtualWorld, player: Any) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    """Build dynamic OpenAI-compatible tools strictly filtered by remaining action_points."""
    slots = dict(getattr(player, "action_points", None) or action_tiers.DEFAULT_BUDGET)
    by_tier = tier_choices(player)
    hint = _scene_summary_hint(world, player.name)

    free_verbs = [v for v in by_tier.get(action_tiers.FREE, []) if v not in ("say", "whisper", "shout", "scream", "sing")]
    minor_verbs = list(by_tier.get(action_tiers.MINOR, []))
    major_verbs = list(by_tier.get(action_tiers.MAJOR, []))

    # A major slot can pay for a minor action (engine/action_tiers.py spend_slot rule)
    can_minor = slots.get("minor", 0) > 0 or slots.get("major", 0) > 0
    can_major = slots.get("major", 0) > 0
    can_free = slots.get("free", 0) > 0

    tools: List[Dict[str, Any]] = []

    if can_free and free_verbs:
        tools.append({
            "type": "function",
            "function": {
                "name": "do_free",
                "description": (
                    f"Perform a FREE action (remaining free slots: {slots.get('free', 0)}). "
                    f"Does not spend minor/major slots. {hint}"
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "action": {"type": "string", "enum": free_verbs},
                        "target": {"type": "string", "description": "Optional target name (item, exit, or person)."},
                        "item": {"type": "string", "description": "Optional item name."},
                    },
                    "required": ["action"],
                    "additionalProperties": False,
                },
            },
        })

    if can_minor and minor_verbs:
        tools.append({
            "type": "function",
            "function": {
                "name": "do_minor",
                "description": (
                    f"Perform a MINOR action (remaining minor: {slots.get('minor', 0)}, major: {slots.get('major', 0)}). "
                    f"Use approach before interacting with distant doors/items. {hint}"
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "action": {"type": "string", "enum": minor_verbs},
                        "target": {"type": "string", "description": "Optional target name (exit, item, or person)."},
                        "item": {"type": "string", "description": "Optional item name."},
                    },
                    "required": ["action"],
                    "additionalProperties": False,
                },
            },
        })

    if can_major and major_verbs:
        tools.append({
            "type": "function",
            "function": {
                "name": "do_major",
                "description": (
                    f"Perform a MAJOR action (remaining major slots: {slots.get('major', 0)}). "
                    f"Once spent, major actions are unavailable until next turn. {hint}"
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "action": {"type": "string", "enum": major_verbs},
                        "target": {"type": "string", "description": "Optional target/direction/person."},
                        "item": {"type": "string", "description": "Optional item name."},
                    },
                    "required": ["action"],
                    "additionalProperties": False,
                },
            },
        })

    tools.append({
        "type": "function",
        "function": {
            "name": "speak",
            "description": "Speak aloud or whisper to someone present. Free action.",
            "parameters": {
                "type": "object",
                "properties": {
                    "text": {"type": "string", "description": "What you say (no surrounding quotes)."},
                    "volume": {"type": "string", "enum": ["whisper", "say", "shout", "scream"]},
                    "tone": {"type": "string", "enum": ["normal", "warm", "teasing", "sarcastic", "cold", "hostile", "serious", "apologetic", "guarded"]},
                    "target": {"type": "string", "description": "Optional listener name for directed whisper."},
                },
                "required": ["text"],
                "additionalProperties": False,
            },
        },
    })

    tools.append({
        "type": "function",
        "function": {
            "name": "recall",
            "description": "Search your own memories for a topic, person, or place. Free.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "What you are trying to remember."},
                },
                "required": ["query"],
                "additionalProperties": False,
            },
        },
    })

    return tools, slots


def _execute_tool(
    client: Any,
    world: VirtualWorld,
    player: Any,
    tool_name: str,
    args: Dict[str, Any],
) -> Dict[str, Any]:
    """Execute one tool call against VirtualWorld via real /api/action + slot gate."""
    if tool_name == "speak":
        text = str(args.get("text") or "").strip()
        if not text:
            return {"ok": False, "error": "Empty speech text."}
        vol = str(args.get("volume") or "say")
        tone = str(args.get("tone") or "normal")
        target = str(args.get("target") or "").strip() or None
        if hasattr(world, "broadcast_speech"):
            world.broadcast_speech(
                player.name,
                text,
                speech_level="normal" if vol == "say" else vol,
                whisper_target=target,
                tone=tone,
            )
        return {"ok": True, "output": f"{player.name} ({vol}, {tone}): {text}", "slots": dict(player.action_points)}

    if tool_name == "recall":
        q = str(args.get("query") or "").strip()
        res = retrieve_associative_memories(player, {"query": q, "area": player.current_area}, world=world, max_results=4)
        mems = [m.get("text", "") for m in (res.get("memories") or []) if m.get("text")]
        return {"ok": True, "recalled": mems or ["Nothing clear comes to mind."], "slots": dict(player.action_points)}

    # Direct per-verb tools map straight to action execution
    DIRECT_VERBS = {"look", "plan", "approach", "drink", "eat", "use", "drop", "examine", "take", "go", "search", "rest", "open", "close"}
    if tool_name in DIRECT_VERBS:
        mapped_args = dict(args)
        mapped_args["action"] = tool_name
        if tool_name == "plan" and mapped_args.get("goal"):
            mapped_args["target"] = mapped_args.pop("goal")
        if tool_name == "go" and mapped_args.get("direction"):
            mapped_args["target"] = mapped_args.pop("direction")
        tool_name = "do_direct"
        args = mapped_args

    if tool_name in ("do_free", "do_minor", "do_major", "do_direct"):
        action = str(args.get("action") or "").strip().lower()
        raw_item = str(args.get("item") or "").strip()
        raw_target = str(args.get("target") or "").strip()
        item = "" if raw_item.lower() in ("null", "none", "n/a") else raw_item
        target = "" if raw_target.lower() in ("null", "none", "n/a") else raw_target
        if not action:
            return {"ok": False, "error": "Missing action verb."}

        # Spend slot through the real action_tiers gate so subsequent rounds
        # dynamically drop spent tiers from the tool schema.
        gate_err, _burst = action_tiers.apply_action_gate(
            player.action_points, action, getattr(player, "burst_pending", 0)
        )
        if gate_err:
            return {
                "ok": False,
                "unaffordable": True,
                "error": gate_err,
                "slots": dict(player.action_points),
            }

        parts = [action]
        if item:
            parts.append(item)
        if target and (not item or target.lower() != item.lower()):
            if action == "use" and item:
                parts.append("on")
            parts.append(target)
        cmd = " ".join(parts)

        prev = getattr(world, "active_player", None)
        world.active_player = player.name
        try:
            resp = client.post("/api/action", json={"action": cmd, "character": player.name})
            payload = resp.get_json(silent=True) or {}
        finally:
            if prev is not None:
                world.active_player = prev

        out = str(payload.get("output") or payload.get("message") or payload.get("error") or "")
        unaffordable = bool(payload.get("slot_blocked")) or ("no " in out.lower() and "slot" in out.lower())
        grounding_err = any(
            pat in out.lower()
            for pat in ("not found", "don't see", "cannot find", "no such", "don't have")
        )
        return {
            "ok": resp.status_code < 400 and not unaffordable and not grounding_err,
            "command": cmd,
            "output": out,
            "unaffordable": unaffordable,
            "grounding_error": grounding_err,
            "slots": dict(player.action_points),
        }

    return {"ok": False, "error": f"Unknown tool: {tool_name}"}


def _chat_with_tools_http(
    api_base: str,
    model: str,
    api_key: str,
    messages: List[Dict[str, Any]],
    tools: List[Dict[str, Any]],
    max_tokens: int = 0,
) -> Tuple[Dict[str, Any], float]:
    url = api_base.rstrip("/") + "/chat/completions"
    payload: Dict[str, Any] = {
        "model": model,
        "messages": messages,
        "tools": tools,
        "tool_choice": "auto",
        "temperature": 0.7,
    }
    if max_tokens and max_tokens > 0:
        payload["max_tokens"] = max_tokens
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key or 'not-needed'}",
        },
        method="POST",
    )
    t0 = time.perf_counter()
    with urllib.request.urlopen(req, timeout=120) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    dt = time.perf_counter() - t0
    msg = (data.get("choices") or [{}])[0].get("message") or {}
    return msg, dt


def run_agentic_turn(
    client: Any,
    world: VirtualWorld,
    char_name: str,
    *,
    api_base: str = "http://localhost:1234/v1",
    model: str = "",
    api_key: str = "not-needed",
    max_rounds: int = 4,
    mock: bool = False,
    tool_style: str = "direct",
) -> Dict[str, Any]:
    player = world.players[char_name]
    player.action_points = dict(action_tiers.DEFAULT_BUDGET)

    # Purpose-built, zero-JSON tool-mode context (no legacy JSON schema cues).
    personality = str(getattr(player, "personality", "") or getattr(player, "description", "") or "").strip()
    state_block = build_character_state(player)
    room_block = build_room_context(world, player)
    recent_mems = [
        f"- {m.get('text', '').strip()}"
        for m in (getattr(player, "memories", None) or [])[-6:]
        if isinstance(m, dict) and str(m.get("text", "")).strip()
    ]
    mem_block = "=== RECENT MEMORIES ===\n" + ("\n".join(recent_mems) if recent_mems else "- None yet.")
    user_context = (
        f"You are {char_name}.\n"
        f"{personality}\n\n"
        f"{state_block}\n\n"
        f"{room_block}\n\n"
        f"{mem_block}\n\n"
        "Decide what to do right now. Use the provided tools one at a time to speak, recall memories, "
        "or take physical actions. Stop calling tools when your turn is complete."
    )

    sys_prompt = (
        f"You are roleplaying as {char_name} inside a live simulation.\n"
        "Stay in character. Write brief first-person thoughts in plain prose (never JSON), "
        "and act strictly through the provided function tools, one tool call per step.\n"
        "Only currently affordable action tiers are offered as tools. When you have finished acting "
        "for this turn, reply briefly with no tool call."
    )
    messages: List[Dict[str, Any]] = [
        {"role": "system", "content": sys_prompt},
        {"role": "user", "content": user_context},
    ]

    stats = {
        "character": char_name,
        "rounds": [],
        "unaffordable_attempts": 0,
        "grounding_errors": 0,
        "total_s": 0.0,
    }

    used_this_turn: set = set()

    for r_idx in range(max_rounds):
        if tool_style == "direct":
            tools, slots_before = build_direct_verb_tools(world, player, used_this_turn=used_this_turn)
        else:
            tools, slots_before = build_tier_tools(world, player)
        offered_names = [t["function"]["name"] for t in tools]

        if mock:
            t0 = time.perf_counter()
            if r_idx == 0:
                msg = {
                    "role": "assistant",
                    "content": "Let me check what's around and talk to Elena.",
                    "tool_calls": [{
                        "id": f"call_{r_idx}",
                        "type": "function",
                        "function": {"name": "speak", "arguments": json.dumps({"text": "Did you hear that hum behind the shelf?", "volume": "whisper", "tone": "guarded"})},
                    }],
                }
            elif r_idx == 1 and "do_major" in offered_names:
                msg = {
                    "role": "assistant",
                    "content": "I'll search the library carefully.",
                    "tool_calls": [{
                        "id": f"call_{r_idx}",
                        "type": "function",
                        "function": {"name": "do_major", "arguments": json.dumps({"action": "search"})},
                    }],
                }
            else:
                # Notice: after r_idx=1 spent major, do_major is NO LONGER in offered_names!
                msg = {"role": "assistant", "content": "Okay, I've done enough for this moment.", "tool_calls": []}
            dt = time.perf_counter() - t0
        else:
            msg, dt = _chat_with_tools_http(api_base, model, api_key, messages, tools)

        stats["total_s"] += dt
        thought = str(msg.get("content") or "").strip()
        calls = msg.get("tool_calls") or []
        round_rec: Dict[str, Any] = {
            "round": r_idx + 1,
            "elapsed_s": round(dt, 2),
            "slots_before": dict(slots_before),
            "tools_offered": offered_names,
            "thought": thought,
            "tool_called": None,
            "outcome": None,
        }

        if not calls:
            stats["rounds"].append(round_rec)
            break

        messages.append({
            "role": "assistant",
            "content": msg.get("content") or "",
            "tool_calls": calls,
        })

        for idx, call in enumerate(calls):
            fn = call.get("function") or {}
            tname = str(fn.get("name") or "")
            raw_args = fn.get("arguments") or "{}"
            try:
                parsed_args = json.loads(raw_args) if isinstance(raw_args, str) else dict(raw_args)
            except Exception:
                parsed_args = {}

            if idx > 0:
                outcome = {"ok": False, "error": "Only the first tool call ran. Review its result before choosing another action."}
            else:
                outcome = _execute_tool(client, world, player, tname, parsed_args)
                used_this_turn.add(tname)
                round_rec["tool_called"] = f"{tname}({json.dumps(parsed_args)})"
                round_rec["outcome"] = outcome
                if outcome.get("unaffordable"):
                    stats["unaffordable_attempts"] += 1
                if outcome.get("grounding_error"):
                    stats["grounding_errors"] += 1

            messages.append({
                "role": "tool",
                "tool_call_id": call.get("id") or f"call_{r_idx}_{idx}",
                "name": tname,
                "content": json.dumps(outcome, ensure_ascii=False),
            })

        round_rec["slots_after"] = dict(player.action_points)
        stats["rounds"].append(round_rec)

    return stats


def _resolve_profile(profile_name: str) -> Optional[Dict[str, str]]:
    from routes.profiles import _load_persisted, _get_env_profiles

    all_p: Dict[str, Dict[str, Any]] = {}
    for src in (_get_env_profiles(), _load_persisted()):
        items = src.get("profiles", []) if isinstance(src, dict) and "profiles" in src else src
        if isinstance(items, dict):
            for k, v in items.items():
                if isinstance(v, dict):
                    all_p[k.lower()] = v
        elif isinstance(items, list):
            for v in items:
                if isinstance(v, dict) and v.get("name"):
                    all_p[str(v["name"]).lower()] = v
    p = all_p.get(profile_name.lower())
    if not p:
        return None
    return {
        "api_base": str(p.get("apiBase") or p.get("api_base") or ""),
        "api_key": str(p.get("apiKey") or p.get("api_key") or ""),
        "model": str(p.get("model") or ""),
    }


def main():
    ap = argparse.ArgumentParser(description="Test dynamic tier-gated tool-calling turn loop")
    ap.add_argument("--scenario", default="data/scenarios/mansion.json")
    ap.add_argument("--chars", default="elena vance,miki")
    ap.add_argument("--profile", default="", help="Profile name from routes/profiles.py (e.g. 'Z.ai')")
    ap.add_argument("--api-base", default="http://localhost:1234/v1")
    ap.add_argument("--model", default="")
    ap.add_argument("--api-key", default="not-needed")
    ap.add_argument("--max-rounds", type=int, default=4)
    ap.add_argument("--tool-style", choices=["direct", "tier_wrappers"], default="direct")
    ap.add_argument("--mock", action="store_true")
    args = ap.parse_args()

    api_base = args.api_base
    api_key = args.api_key
    model = args.model
    if args.profile:
        prof = _resolve_profile(args.profile)
        if not prof:
            raise SystemExit(f"Profile '{args.profile}' not found")
        api_base = prof["api_base"] or api_base
        api_key = prof["api_key"] or api_key
        model = model or prof["model"]

    app, world = _load_scenario(ROOT / args.scenario)
    client = app.test_client()
    chars = [c.strip() for c in args.chars.split(",") if c.strip() in world.players]
    if not chars:
        chars = list(world.players.keys())[:2]

    print(f"Scenario: {args.scenario} | Mode: {'MOCK' if args.mock else f'{args.profile or api_base} ({model})'} | Chars: {chars}")
    for cname in chars:
        p = world.players[cname]
        if getattr(p, "state", "") == "dead":
            p.state = "alive"
            if isinstance(getattr(p, "conditions", None), dict):
                p.conditions.pop("dead", None)
                p.conditions.pop("unconscious", None)
        print(f"\n=== TURN: {cname} (in {p.current_area}) ===")
        res = run_agentic_turn(
            client,
            world,
            cname,
            api_base=api_base,
            model=model,
            api_key=api_key,
            max_rounds=args.max_rounds,
            mock=args.mock,
            tool_style=args.tool_style,
        )
        for rr in res["rounds"]:
            print(f"  [R{rr['round']} | {rr['elapsed_s']}s] offered={rr['tools_offered']} slots={rr['slots_before']}")
            if rr["thought"]:
                print(f"    thought: {rr['thought']}")
            if rr["tool_called"]:
                print(f"    call:    {rr['tool_called']}")
                out = rr["outcome"] or {}
                print(f"    result:  ok={out.get('ok')} -> {out.get('output') or out.get('recalled') or out.get('error')}")
                print(f"    slots->  {rr.get('slots_after')}")
        print(
            f"  SUMMARY: rounds={len(res['rounds'])} total={res['total_s']:.2f}s "
            f"unaffordable={res['unaffordable_attempts']} grounding_errors={res['grounding_errors']}"
        )


if __name__ == "__main__":
    main()
