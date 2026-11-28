"""Direct Per-Verb Affordance Tools for Agentic Tool-Calling Turn Mode (task-1021).

Builds OpenAI-compatible function tools strictly filtered by remaining
``Player.action_points``, live room scene (``build_scene``), carried inventory
(``carrying`` graph edges), and ``used_this_turn`` (preventing repeated
``plan`` / ``look`` loops).

Why direct per-verb tools instead of generic ``do_free(action)`` wrappers:
  - Small local models (1.7B-9B) can smuggle major verbs (``examine``, ``take``)
    into generic wrappers because local decoders do not hard-enforce argument
    ``enum``s. Dropping ``examine`` / ``take`` / ``go`` / ``search`` as tool
    names when ``major == 0`` eliminates unaffordable attempts completely.
  - Large models (e.g. ``glm-4.7``) run ~2.3x faster with direct verb names and
    ``[FREE]`` / ``[MINOR]`` / ``[MAJOR]`` tags than 1-shot JSON.
  - Server-side ``action_tiers.apply_action_gate`` remains mandatory as a hard
    safety net if a model invokes a tool name from earlier conversation history.
"""
from __future__ import annotations

import re
from typing import Any, Callable, Dict, List, Optional, Set, Tuple

from engine import action_tiers
from engine.agent.involuntary import apply_involuntary_speech
from engine.agent.prompt_builder.turn_prompts import _carried_names
from engine.memory_retrieval import retrieve_associative_memories
from engine.scene_snapshot import build_scene

DIRECT_ACTION_VERBS: Set[str] = {
    "look",
    "plan",
    "approach",
    "drink",
    "eat",
    "use",
    "drop",
    "examine",
    "take",
    "go",
    "search",
    "rest",
    "open",
    "close",
}

_THINK_BLOCK_RE = re.compile(r"<think>.*?</think>", re.IGNORECASE | re.DOTALL)
_STRAY_THINK_TAG_RE = re.compile(r"</?think>", re.IGNORECASE)
_NULL_ARG_VALUES = {"null", "none", "n/a", "nil", "undefined"}


def sanitize_tool_prose(text: Any) -> str:
    """Strip <think>...</think> blocks and stray closing tags without truncating prose."""
    raw = str(text or "")
    cleaned = _THINK_BLOCK_RE.sub("", raw)
    cleaned = _STRAY_THINK_TAG_RE.sub("", cleaned)
    return cleaned.strip()


def sanitize_tool_arg(val: Any) -> str:
    """Normalize optional tool arguments, treating literal 'null'/'none' as empty."""
    s = str(val or "").strip()
    if s.lower() in _NULL_ARG_VALUES:
        return ""
    return s


def format_direct_command(tool_name: str, args: Dict[str, Any]) -> str:
    """Convert a direct verb tool call into an engine command string."""
    action = str(tool_name or "").strip().lower()
    if action == "plan":
        goal = sanitize_tool_arg(args.get("goal") or args.get("target") or args.get("item"))
        return f"plan {goal}".strip()
    if action == "go":
        direction = sanitize_tool_arg(args.get("direction") or args.get("target"))
        return f"go {direction}".strip()
    if action == "rest":
        mins = args.get("minutes")
        if isinstance(mins, (int, float)) and mins > 0:
            return f"rest {int(mins)}"
        return "rest"

    item = sanitize_tool_arg(args.get("item"))
    target = sanitize_tool_arg(args.get("target"))
    parts = [action]
    if item:
        parts.append(item)
    if target and (not item or target.lower() != item.lower()):
        if action == "use" and item:
            parts.append("on")
        parts.append(target)
    return " ".join(parts)


def build_direct_verb_tools(
    world: Any,
    player: Any,
    *,
    used_this_turn: Optional[Set[str]] = None,
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    """Build direct per-verb tools strictly filtered by live action_points and room state."""
    used = used_this_turn or set()
    slots = dict(getattr(player, "action_points", None) or action_tiers.DEFAULT_BUDGET)
    can_free = int(slots.get("free", 0)) > 0
    can_minor = int(slots.get("minor", 0)) > 0 or int(slots.get("major", 0)) > 0
    can_major = int(slots.get("major", 0)) > 0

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
    inv_items = _carried_names(world, player)

    all_targets = list(dict.fromkeys(room_items + ways + people))
    target_hint = ", ".join(all_targets[:16]) if all_targets else "anything nearby"
    item_hint = ", ".join(room_items[:14]) if room_items else "visible room items"
    inv_hint = ", ".join(inv_items[:12]) if inv_items else "your carried items"
    consumable_hint = ", ".join(list(dict.fromkeys(inv_items + room_items))[:14]) or "carried or visible items"
    exit_hint = ", ".join(ways[:8]) if ways else "available exits"

    tools: List[Dict[str, Any]] = []

    # ── FREE / ALWAYS AVAILABLE ──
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
                    "tone": {
                        "type": "string",
                        "enum": [
                            "normal", "warm", "teasing", "sarcastic", "cold",
                            "hostile", "serious", "apologetic", "guarded",
                        ],
                    },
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

    # ── MINOR (offered only when minor > 0 or major > 0) ──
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
                    "description": f"[MINOR] Drink a beverage you carry or see ({consumable_hint}).",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "item": {"type": "string", "description": f"Drink item (e.g. {consumable_hint})."},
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
                    "description": f"[MINOR] Eat food you carry or see ({consumable_hint}).",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "item": {"type": "string", "description": f"Food item (e.g. {consumable_hint})."},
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
                    "description": f"[MINOR] Use a carried item ({inv_hint}), optionally on a target.",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "item": {"type": "string", "description": f"Carried item: {inv_hint}"},
                            "target": {"type": "string", "description": f"Optional target ({target_hint})."},
                        },
                        "required": ["item"],
                        "additionalProperties": False,
                    },
                },
            })
            tools.append({
                "type": "function",
                "function": {
                    "name": "drop",
                    "description": f"[MINOR] Drop a carried item ({inv_hint}) in this area.",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "item": {"type": "string", "description": f"Carried item: {inv_hint}"},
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
                    "name": "open",
                    "description": f"[FREE/MINOR] Open a door, way, or container ({target_hint}).",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "target": {"type": "string", "description": f"Door or container: {target_hint}"},
                        },
                        "required": ["target"],
                        "additionalProperties": False,
                    },
                },
            })

    # ── MAJOR (offered only when major > 0) ──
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
                            "direction": {"type": "string", "description": f"Exit: {exit_hint}"},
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


def execute_direct_tool(
    world: Any,
    player: Any,
    tool_name: str,
    args: Dict[str, Any],
    *,
    action_executor: Optional[Callable[[str, str], str]] = None,
) -> Dict[str, Any]:
    """Execute one direct verb tool call with mandatory server-side slot gating."""
    name = str(tool_name or "").strip().lower()
    args = args if isinstance(args, dict) else {}

    if name == "speak":
        text = sanitize_tool_arg(args.get("text"))
        if not text:
            return {"ok": False, "error": "Empty speech text.", "slots": dict(player.action_points)}
        vol = sanitize_tool_arg(args.get("volume")) or "say"
        tone = sanitize_tool_arg(args.get("tone")) or "normal"
        target = sanitize_tool_arg(args.get("target")) or None
        spoken = apply_involuntary_speech(text, player) if player is not None else text
        if hasattr(world, "broadcast_speech"):
            world.broadcast_speech(
                player.name,
                spoken,
                speech_level="normal" if vol == "say" else vol,
                whisper_target=target,
                tone=tone,
            )
        return {
            "ok": True,
            "kind": "speak",
            "speech": spoken,
            "volume": vol,
            "tone": tone,
            "target": target,
            "output": f"{player.name} ({vol}, {tone}): {spoken}",
            "slots": dict(player.action_points),
        }

    if name == "recall":
        query = sanitize_tool_arg(args.get("query"))
        res = retrieve_associative_memories(
            player,
            {"query": query, "area": getattr(player, "current_area", "")},
            world=world,
            max_results=4,
        )
        mems = [str(m.get("text", "")).strip() for m in (res.get("memories") or []) if m.get("text")]
        return {
            "ok": True,
            "kind": "recall",
            "query": query,
            "recalled": mems or ["Nothing clear comes to mind."],
            "slots": dict(player.action_points),
        }

    if name in DIRECT_ACTION_VERBS:
        if not isinstance(getattr(player, "action_points", None), dict):
            player.action_points = dict(action_tiers.DEFAULT_BUDGET)
        gate_err, _burst = action_tiers.apply_action_gate(
            player.action_points,
            name,
            getattr(player, "burst_pending", 0),
        )
        if gate_err:
            return {
                "ok": False,
                "kind": "action",
                "unaffordable": True,
                "error": gate_err,
                "slots": dict(player.action_points),
            }

        cmd = format_direct_command(name, args)
        output = ""
        if action_executor is not None:
            output = str(action_executor(player.name, cmd) or "")
        elif hasattr(world, "process_command"):
            prev = getattr(world, "active_player", None)
            world.active_player = player.name
            try:
                output = str(world.process_command(cmd) or "")
            finally:
                if prev is not None:
                    world.active_player = prev
        else:
            output = f"Executed {cmd}."

        grounding_err = any(
            pat in output.lower()
            for pat in ("not found", "don't see", "cannot find", "no such", "don't have")
        )
        return {
            "ok": not grounding_err,
            "kind": "action",
            "command": cmd,
            "output": output,
            "unaffordable": False,
            "grounding_error": grounding_err,
            "slots": dict(player.action_points),
        }

    return {"ok": False, "error": f"Unknown tool: {tool_name}", "slots": dict(getattr(player, "action_points", {}) or {})}
