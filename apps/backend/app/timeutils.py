from __future__ import annotations

from datetime import datetime, timezone


def parse_gpx_datetime(value: str) -> datetime:
    raw = value.strip()
    # MyChron's bundled converter appends Z after datetime.isoformat(), which
    # can produce the otherwise-invalid `+00:00Z` suffix.
    if raw.endswith("Z"):
        raw = raw[:-1]
    parsed = datetime.fromisoformat(raw)
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def format_gpx_datetime(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
