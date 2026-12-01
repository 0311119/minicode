"""Opt-in OTLP/HTTP JSON trace and metrics exporter using existing httpx client."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping, Sequence
import hashlib
import logging
import math
import os
import time
from typing import Any, Literal
from urllib.parse import unquote

import httpx

logger = logging.getLogger("backend.agent.otlp_exporter")

_BACKGROUND_TASKS: set[asyncio.Task[Any]] = set()
_MAX_BACKGROUND_TASKS = 64


def parse_otlp_headers(raw: str | None) -> dict[str, str]:
    """Parse OTel comma-separated `key=value` header string."""
    headers: dict[str, str] = {}
    if not raw or not isinstance(raw, str):
        return headers
    for entry in raw.split(","):
        if "=" not in entry:
            continue
        key, value = entry.split("=", 1)
        clean_key = key.strip()
        if not clean_key:
            continue
        headers[clean_key] = unquote(value.strip())
    return headers


def resolve_otlp_endpoint(signal: Literal["traces", "metrics"]) -> str:
    """Resolve explicit or base OTLP/HTTP endpoint for traces or metrics."""
    signal_var = (
        "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"
        if signal == "traces"
        else "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT"
    )
    explicit = str(os.environ.get(signal_var) or "").strip()
    if explicit:
        return explicit if explicit.startswith(("http://", "https://")) else ""
    base = str(os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT") or "").strip().rstrip("/")
    if not base or not base.startswith(("http://", "https://")):
        return ""
    suffix = "/v1/traces" if signal == "traces" else "/v1/metrics"
    return base if base.endswith(suffix) else f"{base}{suffix}"


def resolve_otlp_headers(signal: Literal["traces", "metrics"]) -> dict[str, str]:
    """Merge general OTLP headers with signal-specific header overrides."""
    merged = parse_otlp_headers(os.environ.get("OTEL_EXPORTER_OTLP_HEADERS"))
    signal_var = (
        "OTEL_EXPORTER_OTLP_TRACES_HEADERS"
        if signal == "traces"
        else "OTEL_EXPORTER_OTLP_METRICS_HEADERS"
    )
    merged.update(parse_otlp_headers(os.environ.get(signal_var)))
    return merged


def _otlp_attr(key: str, value: Any) -> dict[str, Any]:
    if isinstance(value, bool):
        val_obj: dict[str, Any] = {"boolValue": value}
    elif isinstance(value, int) and not isinstance(value, bool):
        val_obj = {"intValue": str(value)}
    elif isinstance(value, float) and math.isfinite(value):
        val_obj = {"doubleValue": value}
    else:
        val_obj = {"stringValue": str(value)}
    return {"key": str(key), "value": val_obj}


def _stable_hex_id(seed: str, *, length: int) -> str:
    return hashlib.sha256(seed.encode("utf-8", errors="replace")).hexdigest()[:length]


def _span_field(span: Any, key: str, default: Any = "") -> Any:
    if isinstance(span, Mapping):
        return span.get(key, default)
    return getattr(span, key, default)


def build_otlp_traces_payload(
    spans: Sequence[Any],
    *,
    service_name: str = "minicode",
    trace_id: str | None = None,
    attributes: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Build standard OTLP/HTTP v1 JSON `resourceSpans` payload."""
    clean_trace_id = (
        trace_id.lower()
        if isinstance(trace_id, str) and len(trace_id) == 32
        else _stable_hex_id(trace_id or f"trace-{time.time_ns()}", length=32)
    )
    otlp_spans: list[dict[str, Any]] = []
    for idx, span in enumerate(spans):
        span_id_seed = str(_span_field(span, "span_id", "") or f"{clean_trace_id}-{idx}")
        start_ms = float(_span_field(span, "start_ms", 0.0) or 0.0)
        end_ms = max(start_ms, float(_span_field(span, "end_ms", start_ms) or start_ms))
        span_attrs = [_otlp_attr("span.kind", _span_field(span, "kind", "runtime") or "runtime")]
        depends_on = _span_field(span, "depends_on", ())
        if depends_on:
            span_attrs.append(_otlp_attr("span.depends_on", ",".join(str(x) for x in depends_on)))
        otlp_spans.append(
            {
                "traceId": clean_trace_id,
                "spanId": _stable_hex_id(span_id_seed, length=16),
                "name": str(_span_field(span, "name", "span") or "span"),
                "kind": 1,
                "startTimeUnixNano": str(int(start_ms * 1_000_000)),
                "endTimeUnixNano": str(int(end_ms * 1_000_000)),
                "attributes": span_attrs,
            }
        )
    resource_attrs = [_otlp_attr("service.name", service_name)]
    if attributes:
        for k, v in attributes.items():
            resource_attrs.append(_otlp_attr(k, v))
    return {
        "resourceSpans": [
            {
                "resource": {"attributes": resource_attrs},
                "scopeSpans": [
                    {
                        "scope": {"name": "backend.agent.turn_trace"},
                        "spans": otlp_spans,
                    }
                ],
            }
        ]
    }


def _collect_numeric_fields(
    mapping: Mapping[str, Any],
    *,
    prefix: str = "",
) -> list[tuple[str, float, bool]]:
    collected: list[tuple[str, float, bool]] = []
    for key, value in mapping.items():
        if key in {"ts", "timestamp_ms"} and not prefix:
            continue
        name = f"{prefix}.{key}" if prefix else str(key)
        if isinstance(value, bool):
            continue
        if isinstance(value, int):
            collected.append((name, float(value), True))
        elif isinstance(value, float) and math.isfinite(value):
            collected.append((name, value, False))
        elif isinstance(value, Mapping):
            collected.extend(_collect_numeric_fields(value, prefix=name))
    return collected


def build_otlp_metrics_payload(
    metrics: Sequence[Mapping[str, Any]],
    *,
    service_name: str = "minicode",
) -> dict[str, Any]:
    """Build standard OTLP/HTTP v1 JSON `resourceMetrics` from runtime metric records."""
    grouped: dict[str, list[dict[str, Any]]] = {}
    for record in metrics:
        event_name = str(record.get("event") or "runtime_metric")
        ts_ms = record.get("timestamp_ms") or record.get("ts")
        time_unix_nano = str(int(float(ts_ms) * 1_000_000)) if isinstance(ts_ms, (int, float)) else str(time.time_ns())
        dp_attrs = [_otlp_attr("event", event_name)]
        for extra_key in ("conversation_id", "turn_id"):
            if record.get(extra_key):
                dp_attrs.append(_otlp_attr(extra_key, record[extra_key]))
        for field_name, num_val, is_int in _collect_numeric_fields(record):
            metric_name = f"minicode.{event_name}.{field_name}"
            dp: dict[str, Any] = {
                "attributes": dp_attrs,
                "timeUnixNano": time_unix_nano,
                "asInt" if is_int else "asDouble": str(int(num_val)) if is_int else num_val,
            }
            grouped.setdefault(metric_name, []).append(dp)
        if event_name and not _collect_numeric_fields(record):
            metric_name = f"minicode.{event_name}.count"
            grouped.setdefault(metric_name, []).append(
                {
                    "attributes": dp_attrs,
                    "timeUnixNano": time_unix_nano,
                    "asInt": "1",
                }
            )

    otlp_metrics = [
        {
            "name": name,
            "gauge": {"dataPoints": points},
        }
        for name, points in grouped.items()
    ]
    return {
        "resourceMetrics": [
            {
                "resource": {"attributes": [_otlp_attr("service.name", service_name)]},
                "scopeMetrics": [
                    {
                        "scope": {"name": "backend.agent.runtime"},
                        "metrics": otlp_metrics,
                    }
                ],
            }
        ]
    }


async def _post_otlp_json(
    url: str,
    payload: dict[str, Any],
    *,
    headers: Mapping[str, str],
    transport: httpx.AsyncBaseTransport | None = None,
    timeout_seconds: float = 3.0,
) -> bool:
    req_headers = {"content-type": "application/json", **headers}
    try:
        async with httpx.AsyncClient(
            timeout=max(0.2, float(timeout_seconds)),
            follow_redirects=False,
            trust_env=False,
            transport=transport,
        ) as client:
            response = await client.post(url, json=payload, headers=req_headers)
        if 200 <= response.status_code < 300:
            return True
        logger.debug("OTLP export to %s returned status %s", url, response.status_code)
        return False
    except Exception as exc:
        logger.debug("OTLP export to %s failed: %s", url, exc)
        return False


async def export_otlp_traces(
    spans: Sequence[Any],
    *,
    service_name: str = "minicode",
    trace_id: str | None = None,
    attributes: Mapping[str, Any] | None = None,
    endpoint: str | None = None,
    headers: Mapping[str, str] | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    timeout_seconds: float = 3.0,
) -> bool:
    """Export spans as OTLP/HTTP JSON when an endpoint is configured."""
    url = str(endpoint).strip() if endpoint is not None else resolve_otlp_endpoint("traces")
    if not url or not spans:
        return False
    payload = build_otlp_traces_payload(
        spans,
        service_name=service_name,
        trace_id=trace_id,
        attributes=attributes,
    )
    resolved_headers = dict(resolve_otlp_headers("traces"))
    if headers:
        resolved_headers.update(headers)
    return await _post_otlp_json(
        url,
        payload,
        headers=resolved_headers,
        transport=transport,
        timeout_seconds=timeout_seconds,
    )


async def export_otlp_metrics(
    metrics: Sequence[Mapping[str, Any]],
    *,
    service_name: str = "minicode",
    endpoint: str | None = None,
    headers: Mapping[str, str] | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    timeout_seconds: float = 3.0,
) -> bool:
    """Export runtime metrics as OTLP/HTTP JSON when an endpoint is configured."""
    url = str(endpoint).strip() if endpoint is not None else resolve_otlp_endpoint("metrics")
    if not url or not metrics:
        return False
    payload = build_otlp_metrics_payload(metrics, service_name=service_name)
    resolved_headers = dict(resolve_otlp_headers("metrics"))
    if headers:
        resolved_headers.update(headers)
    return await _post_otlp_json(
        url,
        payload,
        headers=resolved_headers,
        transport=transport,
        timeout_seconds=timeout_seconds,
    )


def schedule_otlp_metrics_export(metrics: Sequence[Mapping[str, Any]]) -> bool:
    """Schedule non-blocking OTLP metrics export on the running loop when configured."""
    if not metrics or not resolve_otlp_endpoint("metrics"):
        return False
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return False
    if len(_BACKGROUND_TASKS) >= _MAX_BACKGROUND_TASKS:
        return False
    snapshot = [dict(item) for item in metrics]
    task = loop.create_task(export_otlp_metrics(snapshot), name="otlp-metrics-export")
    _BACKGROUND_TASKS.add(task)
    task.add_done_callback(_BACKGROUND_TASKS.discard)
    return True


def schedule_otlp_traces_export(
    spans: Sequence[Any],
    *,
    trace_id: str | None = None,
    attributes: Mapping[str, Any] | None = None,
) -> bool:
    """Schedule non-blocking OTLP trace span export on the running loop when configured."""
    if not spans or not resolve_otlp_endpoint("traces"):
        return False
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return False
    if len(_BACKGROUND_TASKS) >= _MAX_BACKGROUND_TASKS:
        return False
    snapshot = list(spans)
    attrs = dict(attributes) if attributes else None
    task = loop.create_task(
        export_otlp_traces(snapshot, trace_id=trace_id, attributes=attrs),
        name="otlp-traces-export",
    )
    _BACKGROUND_TASKS.add(task)
    task.add_done_callback(_BACKGROUND_TASKS.discard)
    return True
