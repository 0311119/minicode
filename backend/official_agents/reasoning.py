"""Native reasoning selections: no inferred provider parameter names or levels."""
from __future__ import annotations


def config_choices(options):
    for choice in options or []:
        if not isinstance(choice, dict):
            continue
        if isinstance(choice.get("options"), list):
            yield from config_choices(choice["options"])
        elif isinstance(choice.get("value"), str):
            yield choice


def cursor_model_options(model):
    """Preserve opaque native catalog metadata without assigning effort semantics."""
    def text(value):
        return str(value)[:1000]
    parameters = [{"id": text(p["id"]), "displayName": text(p.get("displayName", p["id"])),
        "values": [{"value": text(v["value"]), "displayName": text(v.get("displayName", v["value"]))}
            for v in p.get("values", [])[:100] if isinstance(v, dict) and isinstance(v.get("value"), str)]}
        for p in (model.get("parameters") or [])[:100] if isinstance(p, dict) and isinstance(p.get("id"), str)]
    variants = [{"displayName": text(v.get("displayName", "")),
        "params": [{"id": text(p["id"]), "value": text(p["value"])} for p in v.get("params", [])[:100]
            if isinstance(p, dict) and isinstance(p.get("id"), str) and isinstance(p.get("value"), str)],
        **{key: v[key] for key in ("isDefault", "isMaxMode") if isinstance(v.get(key), bool)}}
        for v in (model.get("variants") or [])[:100] if isinstance(v, dict)]
    return {"parameters": parameters, "variants": variants}


def validate_reasoning_effort(models, model, effort):
    if effort is None:
        return None
    selected = next((entry for entry in models if entry.get("id") == model), {})
    if not isinstance(effort, str) or not effort or effort not in selected.get("reasoning_efforts", []):
        raise ValueError("Reasoning effort is not available for this official agent model; refresh its model list")
    return effort
