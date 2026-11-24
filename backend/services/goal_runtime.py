"""Persisted goals, charged from the real provider usage and existing turn owner."""
from __future__ import annotations

from html import escape
from pathlib import Path
from time import monotonic
from uuid import uuid4

from backend.conversations.models import utc_now_iso
from backend.tools.base import ToolCallCompleted, ToolCallFailed, ToolCallOutcome


def new_goal(objective, *, token_budget=None, source="model"):
    now = utc_now_iso()
    return {"id": uuid4().hex, "text": objective, "status": "active", "token_budget": token_budget,
        "tokens_used": 0, "time_used_seconds": 0, "created_at": now, "updated_at": now,
        "source": source, "_continuation_pending": True,
        "_empty_turns": 0, "_execution_failures": 0}


def goal_response(goal, conversation_id):
    if not goal:
        return {"goal": None, "remaining_tokens": None}
    budget = goal.get("token_budget")
    return {"goal": {"thread_id": conversation_id, "objective": goal["text"], "status": goal["status"],
        **{key: goal.get(key) for key in ("token_budget", "tokens_used", "time_used_seconds", "created_at", "updated_at")}},
        "remaining_tokens": max(0, budget - goal.get("tokens_used", 0)) if budget is not None else None}


def apply_budget(goal):
    if goal.get("token_budget") is not None and goal.get("tokens_used", 0) >= goal["token_budget"]:
        goal.update(status="budget_limited", _continuation_pending=False)


def _account_goal_usage(repository, conversation_id, *, goal_id, seconds, tokens, mode):
    statuses = {
        "active_only": {"active", "budget_limited"},
        "active_or_complete": {"active", "budget_limited", "complete"},
        "active_or_stopped": {"active", "paused", "blocked", "usage_limited", "budget_limited"},
    }[mode]
    eligible = False

    def mutate(goal):
        nonlocal eligible
        eligible = goal.get("status") in statuses
        if not eligible or seconds == 0 and tokens == 0:
            return goal
        goal["time_used_seconds"] = goal.get("time_used_seconds", 0) + seconds
        goal["tokens_used"] = goal.get("tokens_used", 0) + tokens
        goal["updated_at"] = utc_now_iso()
        if mode == "active_or_stopped" or goal["status"] == "active":
            apply_budget(goal)
        return goal

    record = repository.mutate_goal(conversation_id, mutate, expected_goal_id=goal_id)
    return record if eligible else None


class GoalWallClockAccounting:
    """Loaded-thread clock; persisted usage contains only whole elapsed seconds."""

    def __init__(self):
        self.goal_id = ""
        self._accounted_at = monotonic()

    def mark_active(self, goal_id):
        if self.goal_id != goal_id:
            self.goal_id = goal_id
            self._accounted_at = monotonic()

    def clear_active(self, goal_id):
        if self.goal_id == goal_id:
            self.goal_id = ""
            self._accounted_at = monotonic()

    def restore(self, goal):
        if goal.get("status") == "active":
            self.mark_active(goal["id"])
        else:
            self.clear_active(self.goal_id)

    def elapsed_seconds(self, goal_id):
        return int(monotonic() - self._accounted_at) if self.goal_id == goal_id else 0

    def mark_accounted(self, goal_id, seconds):
        if self.goal_id == goal_id:
            self._accounted_at += seconds

    def account_idle(self, repository, conversation_id):
        goal_id = self.goal_id
        if not goal_id:
            return None
        seconds = self.elapsed_seconds(goal_id)
        if seconds == 0:
            return None
        record = _account_goal_usage(repository, conversation_id, goal_id=goal_id,
            seconds=seconds, tokens=0, mode="active_only")
        if record is None:
            self.clear_active(goal_id)
            return None
        self.mark_accounted(goal_id, seconds)
        if record.goal["status"] != "active":
            self.clear_active(goal_id)
        return record


def _render_goal_prompt(goal, template_name, *, unbounded_remaining):
    template = Path(__file__).with_name(template_name).read_text(encoding="utf-8")
    values = {"objective": escape(goal["text"], quote=False), "tokens_used": goal.get("tokens_used", 0),
        "token_budget": goal.get("token_budget") if goal.get("token_budget") is not None else "none",
        "remaining_tokens": max(0, goal["token_budget"] - goal.get("tokens_used", 0)) if goal.get("token_budget") is not None else unbounded_remaining}
    for name, value in values.items():
        template = template.replace("{{ " + name + " }}", str(value))
    return template


def continuation_prompt(goal):
    return _render_goal_prompt(goal, "goal_continuation.md", unbounded_remaining="unbounded")


def objective_updated_prompt(goal):
    return _render_goal_prompt(goal, "goal_objective_updated.md", unbounded_remaining="unknown")


class GoalTurnAccounting:
    def __init__(self, repository, conversation_id, *, wall_clock, automatic=False):
        self.repository = repository
        self.conversation_id = conversation_id
        self.wall_clock = wall_clock
        self.automatic = automatic
        self.goal_id = ""
        self.usage = {}
        self.accounted = {}
        self.finished = False
        self.has_activity = False
        self.empty_final = False
        self.failed_execution = False
        self.successful_tool = False
        self.execution_failure_goal_id = ""
        self.pending_steering = []
        self.pending_user_updates = []
        self.revision = None
        record = repository.get_conversation_summary(conversation_id)
        if record is not None and record.goal and record.goal.get("status") in {"active", "budget_limited"}:
            self.goal_id = record.goal.get("id", "")
            if record.goal.get("_execution_failures", 0):
                self.execution_failure_goal_id = self.goal_id
            def start_turn(goal):
                goal["_continuation_pending"] = False
                return goal
            repository.mutate_goal(conversation_id, start_turn, expected_goal_id=self.goal_id)
            self.wall_clock.mark_active(self.goal_id)

    def register_usage(self, run_id, usage):
        self.usage[run_id] = usage
        self.accounted[run_id] = usage.billable_tokens

    def mark_active(self, goal):
        if self.goal_id != goal["id"]:
            self.failed_execution = False
            self.successful_tool = False
            self.automatic = False
            self.goal_id = goal["id"]
            self.accounted = {run_id: usage.billable_tokens for run_id, usage in self.usage.items()}
        if self.execution_failure_goal_id != goal["id"]:
            self.execution_failure_goal_id = goal["id"] if goal.get("_execution_failures", 0) else ""
        self.wall_clock.mark_active(goal["id"])

    def _clear_accounting_owner(self):
        self.wall_clock.clear_active(self.goal_id)
        self.goal_id = ""
        self.accounted = {run_id: usage.billable_tokens for run_id, usage in self.usage.items()}

    def clear_active(self):
        self._clear_accounting_owner()
        self.failed_execution = False
        self.successful_tool = False
        self.execution_failure_goal_id = ""
        self.automatic = False

    def prepare_external_update(self):
        self.automatic = False
        self._mutate_tracked_goal(lambda goal: goal.update(_empty_turns=0))
        return self.account(clear_budget_limited=True)

    def apply_external_update(self, goal, previous_goal):
        self.automatic = False
        if goal.get("status") == "active":
            self.mark_active(goal)
            if previous_goal.get("id") == goal["id"] and previous_goal.get("text") != goal["text"]:
                self.pending_steering.append(objective_updated_prompt(goal))
        elif not (goal.get("status") == "budget_limited" and goal.get("id") == previous_goal.get("id") and not self.finished):
            self.clear_active()

    def _mutate_tracked_goal(self, update, *, statuses=frozenset({"active", "budget_limited"})):
        if not self.goal_id:
            return None
        eligible = False
        def mutate(goal):
            nonlocal eligible
            eligible = goal.get("status") in statuses
            if eligible:
                update(goal)
            return goal
        record = self.repository.mutate_goal(self.conversation_id, mutate, expected_goal_id=self.goal_id)
        if record is not None:
            self.revision = record.revision
        return record if eligible else None

    def record_activity(self):
        if self.finished:
            return
        self.has_activity = True
        if self.goal_id and self._mutate_tracked_goal(lambda goal: goal.update(_empty_turns=0)) is None:
            self.clear_active()

    def record_item(self, item):
        if self.finished:
            return
        if item["type"] == "agent_message":
            has_text = bool(item.get("text", "").strip())
            if has_text or item.get("questions") is not None:
                self.record_activity()
            phase = item.get("phase") or ("commentary" if item.get("source") == "commentary" else "final_answer")
            self.empty_final |= not has_text and phase in {"final_answer", "final"}
        elif item["type"] == "reasoning":
            if any(text.strip() for text in item.get("summary_text", [])):
                self.record_activity()
        else:
            self.record_activity()

    def record_tool_outcome(self, outcome: ToolCallOutcome, *, default_exec=False):
        if self.finished:
            return
        self.record_activity()
        if not self.goal_id:
            return
        if isinstance(outcome, ToolCallCompleted) and outcome.success:
            self.successful_tool = True
            self.execution_failure_goal_id = ""
            self._mutate_tracked_goal(lambda goal: goal.update(_execution_failures=0))
        elif isinstance(outcome, ToolCallFailed) and outcome.handler_executed and default_exec:
            self.failed_execution = True

    def take_steering(self):
        pending, self.pending_steering = self.pending_steering, []
        return pending

    def take_user_updates(self):
        pending, self.pending_user_updates = self.pending_user_updates, []
        return pending

    def account(self, *, clear_budget_limited=False, mode="active_only"):
        if not self.goal_id:
            return None
        totals = {run_id: usage.billable_tokens for run_id, usage in self.usage.items()}
        delta = max(0, sum(total - self.accounted.get(run_id, 0) for run_id, total in totals.items()))
        seconds = self.wall_clock.elapsed_seconds(self.goal_id)
        record = _account_goal_usage(self.repository, self.conversation_id, goal_id=self.goal_id,
            seconds=seconds, tokens=delta, mode=mode)
        if record is None:
            self.clear_active()
            return None
        self.revision = record.revision
        self.accounted = totals
        self.wall_clock.mark_accounted(self.goal_id, seconds)
        if (seconds or delta) and record.goal["status"] != "active" and (
            record.goal["status"] != "budget_limited" or clear_budget_limited
        ):
            self._clear_accounting_owner()
        return record.goal

    def finish(self, *, status, reason=""):
        if self.finished:
            return None
        self.account()
        def mutate(goal):
            if goal["status"] == "budget_limited":
                goal.update(_continuation_pending=False, _empty_turns=0, _execution_failures=0)
                if status == "failed" and reason in {"usage_limit", "usage_limit_exceeded"}:
                    goal.update(status="usage_limited", updated_at=utc_now_iso())
                return
            stopped = status in {"completed", "partial"}
            interrupted = status == "cancelled" and reason in {"interrupted", "user_interrupted"}
            empty = self.automatic and not self.has_activity and ((stopped and self.empty_final) or interrupted)
            goal["_empty_turns"] = goal.get("_empty_turns", 0) + 1 if empty else 0
            if stopped and self.failed_execution and not self.successful_tool:
                self.execution_failure_goal_id = goal["id"]
                goal["_execution_failures"] = goal.get("_execution_failures", 0) + 1
            if status == "failed":
                goal["status"] = "usage_limited" if reason in {"usage_limit", "usage_limit_exceeded"} else "blocked"
            elif goal["_empty_turns"] >= 3 or goal.get("_execution_failures", 0) >= 3:
                goal["status"] = "blocked"
            goal["_continuation_pending"] = stopped and goal["status"] == "active"
            goal["updated_at"] = utc_now_iso()
        record = self._mutate_tracked_goal(mutate)
        self.finished = True
        if record is None or record.goal["status"] != "active":
            self.clear_active()
        return record.goal if record is not None else None
