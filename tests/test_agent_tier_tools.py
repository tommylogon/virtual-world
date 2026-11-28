"""Tests for task-1021: Direct Per-Verb Affordance Tool Turn Mode."""

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from engine import action_tiers
from engine.agent.llm_client import LLMResult
from engine.agent.prompt_builder import build_tool_turn_messages
from engine.agent.runner import AgentRunner
from engine.agent.tier_tools import (
    build_direct_verb_tools,
    execute_direct_tool,
    format_direct_command,
    sanitize_tool_arg,
    sanitize_tool_prose,
)
from graph import Edge, Node, EDGE_CONNECTION, EDGE_CONTAINS
from player import Player
from virtual_world_engine import VirtualWorld


def _make_world():
    world = VirtualWorld()
    lib = Node("area_library", "area", "library", {"description": "Dusty library."})
    foyer = Node("area_foyer", "area", "foyer", {"description": "Dim foyer."})
    door = Node("way_door", "way", "oak door", {})
    pitcher = Node("item_pitcher", "item", "water_pitcher", {"tags": ["drink"]})
    bottle = Node("item_bottle", "item", "water_bottle", {"tags": ["drink"]})
    for n in (lib, foyer, door, pitcher, bottle):
        world.graph.add_node(n)
    world.graph.add_edge(Edge(pitcher.id, lib.id, EDGE_CONTAINS))
    world.graph.add_edge(Edge(lib.id, door.id, EDGE_CONNECTION, {"direction": "south"}))

    elena = Player("elena")
    elena.current_area = "library"
    elena.personality = "Methodical paranormal investigator."
    world.add_player(elena)
    # Carried item via real 'carrying' edge
    world.graph.add_edge(Edge("player_elena", bottle.id, "carrying"))
    return world, elena


def test_build_direct_verb_tools_prunes_by_action_points_and_used_set():
    world, elena = _make_world()
    elena.action_points = {"major": 1, "minor": 1, "free": 3, "activity": 1}

    tools, _ = build_direct_verb_tools(world, elena)
    names = {t["function"]["name"] for t in tools}
    assert {"speak", "recall", "look", "plan", "approach", "drink", "eat", "use", "drop", "examine", "take", "go", "search"}.issubset(names)
    # Real carried item from 'carrying' edge appears in drink/use descriptions
    drink_tool = next(t for t in tools if t["function"]["name"] == "drink")
    assert "water_bottle" in drink_tool["function"]["description"]

    # Spend major -> examine, take, go, search disappear
    elena.action_points["major"] = 0
    tools_no_major, _ = build_direct_verb_tools(world, elena, used_this_turn={"plan", "look"})
    names2 = {t["function"]["name"] for t in tools_no_major}
    assert not ({"examine", "take", "go", "search"} & names2)
    assert "plan" not in names2 and "look" not in names2
    assert "approach" in names2 and "drink" in names2

    # Spend minor too -> approach, drink, eat, use, drop disappear
    elena.action_points["minor"] = 0
    tools_free_only, _ = build_direct_verb_tools(world, elena, used_this_turn={"plan"})
    names3 = {t["function"]["name"] for t in tools_free_only}
    assert names3 == {"speak", "recall", "look"}


def test_sanitizers_and_command_formatting():
    assert sanitize_tool_prose("<think>secret</think>Actual thought.</think>") == "Actual thought."
    assert sanitize_tool_arg("null") == ""
    assert sanitize_tool_arg("None") == ""
    assert sanitize_tool_arg("diary") == "diary"
    assert format_direct_command("take", {"item": "protein_bar", "target": "protein_bar"}) == "take protein_bar"
    assert format_direct_command("use", {"item": "iron_key", "target": "front_door"}) == "use iron_key on front_door"
    assert format_direct_command("plan", {"goal": "check fireplace"}) == "plan check fireplace"
    assert format_direct_command("go", {"direction": "south"}) == "go south"


def test_zero_json_tool_prompt_has_no_legacy_json_instructions():
    world, _ = _make_world()
    msgs = build_tool_turn_messages(world, "elena")
    assert len(msgs) == 2
    combined = msgs[0]["content"] + "\n" + msgs[1]["content"]
    assert "inner_monologue" not in combined
    assert "Respond ONLY with a single JSON" not in combined
    assert "=== JSON RULES ===" not in combined


def test_runner_step_character_tool_mode_prunes_and_enforces_slots():
    world, elena = _make_world()
    elena.action_points = dict(action_tiers.DEFAULT_BUDGET)

    class FakeToolLLM:
        def __init__(self):
            self.seen_tools = []
            self.turn = 0

        def chat_with_tools(self, messages, tools, **kwargs):
            self.seen_tools.append([t["function"]["name"] for t in tools])
            self.turn += 1
            if self.turn == 1:
                return LLMResult(
                    content="<think>internal</think>I should inspect the pitcher first.",
                    tool_calls=[{
                        "id": "c1",
                        "type": "function",
                        "function": {"name": "examine", "arguments": json.dumps({"target": "water_pitcher"})},
                    }],
                )
            if self.turn == 2:
                # Server safety net: even if model calls examine from history, apply_action_gate blocks it
                return LLMResult(
                    content="Let me try drinking instead.",
                    tool_calls=[{
                        "id": "c2",
                        "type": "function",
                        "function": {"name": "drink", "arguments": json.dumps({"item": "water_bottle"})},
                    }],
                )
            return LLMResult(content="Done for now.", tool_calls=[])

    executed = []
    llm = FakeToolLLM()
    runner = AgentRunner(world, llm)
    res = runner.step_character_tool_mode(
        "elena",
        max_rounds=4,
        action_executor=lambda cname, cmd: (executed.append(cmd) or f"OK: {cmd}"),
    )
    assert len(res["rounds"]) == 3
    assert res["unaffordable_attempts"] == 0
    assert executed == ["examine water_pitcher", "drink water_bottle"]
    # Round 1 had examine; Round 2 pruned examine because major dropped to 0
    assert "examine" in llm.seen_tools[0]
    assert "examine" not in llm.seen_tools[1]
    assert "drink" in llm.seen_tools[1]
    # Round 3 pruned drink too because minor dropped to 0
    assert "drink" not in llm.seen_tools[2]
    assert res["rounds"][0]["thought"] == "I should inspect the pitcher first."
    assert "<think>" not in res["rounds"][0]["thought"]
