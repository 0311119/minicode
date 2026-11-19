from __future__ import annotations

from dataclasses import dataclass
import time
from typing import Any, Literal

from backend.conversations.models import utc_now_iso
from backend.services.runtime_control_service import CommandOutcome
from backend.services.command_target import resolve_conversation_target as resolve_goal_target
from backend.services.goal_runtime import new_goal

GoalEventScope = Literal["none", "active", "always"]
GoalStatus = Literal["active", "paused", "blocked", "usage_limited", "budget_limited", "complete"]


class GoalRequestError(ValueError):
    """A goal request rejected before accounting or recording user intent."""


@dataclass(frozen=True)
class GoalRequest:
    action: str
    objective: str | None = None
    status: GoalStatus | None = None
    update_token_budget: bool = False
    token_budget: int | None = None


@dataclass(frozen=True)
class GoalAction:
    should_update: bool
    next_goal: dict[str, Any]
    event_scope: GoalEventScope
    outcome: CommandOutcome


def normalize_goal_request(data: dict[str, Any], *, max_token_budget: int | None = None) -> GoalRequest:
    action = str(data.get("action") or "set").strip().lower()
    if action in {"show", "status", "inspect"}:
        return GoalRequest("show")
    if action in {"clear", "delete", "reset"}:
        return GoalRequest("clear")

    objective = data.get("text", data.get("goal"))
    if objective is not None:
        if not isinstance(objective, str):
            raise GoalRequestError("goal objective must be a string")
        objective = objective.strip()
        if not objective:
            raise GoalRequestError("goal objective must not be empty")
        if len(objective) > 4000:
            raise GoalRequestError("Goal exceeds the 4000-character limit.")

    status = "paused" if action == "pause" else "active" if action == "resume" else data.get("status")
    if status is not None and status not in {"active", "paused", "blocked", "usage_limited", "budget_limited", "complete"}:
        raise GoalRequestError("invalid goal status")

    update_token_budget = "token_budget" in data
    budget = data.get("token_budget")
    if update_token_budget and budget is None:
        budget = max_token_budget
    if budget is not None:
        if isinstance(budget, bool) or not isinstance(budget, int) or not 1 <= budget <= (1 << 63) - 1:
            raise GoalRequestError("token_budget must be a positive integer")
        if max_token_budget is not None and budget > max_token_budget:
            raise GoalRequestError(f"token_budget exceeds the configured maximum {max_token_budget}")
    return GoalRequest(action, objective, status, update_token_budget,
        max_token_budget if budget is None else budget)


def build_goal_updated_payload(
    *,
    conversation_id: str,
    goal: dict[str, Any],
    source: str,
    updated_at: str = "",
    revision: int | None = None,
) -> dict[str, Any]:
    payload = {
        "type": "goal.updated",
        "conversation_id": conversation_id,
        "goal": dict(goal or {}),
        "source": source,
    }
    if str(updated_at or "").strip():
        payload["updated_at"] = str(updated_at).strip()
    if revision is not None:
        if (
            isinstance(revision, bool)
            or not isinstance(revision, int)
            or revision < 0
            or revision > 9_007_199_254_740_991
        ):
            raise ValueError("revision must be a non-negative integer")
        payload["revision"] = revision
    return payload


def prepare_goal_action(
    request: GoalRequest,
    *,
    conversation_id: str,
    current_goal: dict[str, Any],
    source: str,
    tracked_goal_id: str = "",
    execution_failure_goal_id: str = "",
) -> GoalAction:
    def outcome(message: str, goal: dict[str, Any], *, level: str = "info") -> CommandOutcome:
        return CommandOutcome("goal", message, level=level,
            data={"conversation_id": conversation_id, "goal": goal})

    if request.action == "show":
        message = (f"Goal is {current_goal.get('status', 'active')}: {current_goal['text']}"
            if current_goal else "No goal is set for this conversation.")
        return GoalAction(False, current_goal, "always", outcome(message, current_goal))
    if request.action == "clear":
        return GoalAction(True, {}, "active", outcome("Cleared the conversation goal.", {}))
    if not current_goal and request.objective is None:
        return GoalAction(False, current_goal, "none", outcome(
            f"cannot update goal for conversation {conversation_id}: no goal exists", {}, level="error"))

    # External edits retain the epoch, including completed goals. Model
    # create_goal alone starts another epoch after completion.
    next_goal = dict(current_goal) if current_goal else new_goal(
        request.objective, token_budget=request.token_budget, source=source)
    if request.objective is not None:
        next_goal["text"] = request.objective
    if request.update_token_budget:
        next_goal["token_budget"] = request.token_budget

    previous_status = current_goal.get("status")
    status = request.status if request.status is not None else next_goal["status"]
    if previous_status == "budget_limited" and request.status in {"paused", "blocked"}:
        status = "budget_limited"
    elif status == "active" and (request.status is not None or request.update_token_budget or not current_goal):
        budget = next_goal.get("token_budget")
        if budget is not None and next_goal.get("tokens_used", 0) >= budget:
            status = "budget_limited"
    next_goal.update(status=status, _empty_turns=0, _continuation_pending=status == "active")
    if request.objective is not None or request.status is not None or request.update_token_budget:
        next_goal.update(updated_at=utc_now_iso(), source=source)
    preserve_execution = previous_status == "active" and status == "active" or (
        previous_status in {"active", "budget_limited"} and status in {"active", "budget_limited"}
        and current_goal.get("id") == execution_failure_goal_id)
    if not preserve_execution:
        next_goal["_execution_failures"] = 0
    if status == "active" and previous_status != "active" and current_goal.get("id") != tracked_goal_id:
        next_goal["_accounted_at"] = time.time()

    message = f"Goal {status}." if request.action in {"pause", "resume"} else "Updated the conversation goal."
    return GoalAction(True, next_goal, "active", outcome(message, next_goal))
