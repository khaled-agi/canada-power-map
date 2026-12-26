"""What every collector shares: typed failures, retries, health records and freshness rules.

A source's health keeps three times apart, because they answer different questions:
  attempted  when this project last tried to read the source
  retrieved  when it last succeeded
  observed   the newest time the source itself gives for its data (empty if it gives none)
A failed read never empties a source: the last good rows stay, with their original times.
The rules in `status_of` are repeated in web/src/freshness.ts; pipeline/freshness_cases.json
holds the shared test cases that keep the two in step.
"""

from __future__ import annotations

import datetime as dt
import json
import math
import re
import socket
import statistics
import subprocess
import time
from pathlib import Path
from urllib.error import HTTPError, URLError

UTC = dt.timezone.utc
CATALOGUE = json.loads((Path(__file__).with_name("catalogue.json")).read_text(encoding="utf-8"))
SOURCES = {s["id"]: s for s in CATALOGUE["sources"]}
HISTORY = 30  # attempts remembered per source
FUTURE_MINUTES = 10  # clock differences tolerated before a "future" time is called wrong


class FeedError(Exception):
    """A read that failed, with a short machine-readable reason."""

    def __init__(self, kind: str, message: str, status: int | None = None):
        super().__init__(message)
        self.kind, self.status = kind, status


class SchemaError(FeedError):
    def __init__(self, message: str):
        super().__init__("schema", message)


def describe(error: BaseException) -> dict:
    """Any exception → {kind, message}, without URLs' query strings or long bodies."""
    message = re.sub(r"\?\S+", "?…", str(error) or type(error).__name__)[:200]
    if isinstance(error, FeedError):
        kind = error.kind
    elif isinstance(error, HTTPError):
        kind, message = f"http_{error.code}", f"HTTP {error.code}"
    elif isinstance(error, (TimeoutError, socket.timeout)):
        kind = "timeout"
    elif isinstance(error, URLError):
        kind = "timeout" if isinstance(error.reason, (TimeoutError, socket.timeout)) else "connection"
    elif isinstance(error, (ValueError, KeyError, TypeError, IndexError, AttributeError)):
        kind = "schema"  # the reply arrived but wasn't what the source normally sends
        message = f"{type(error).__name__}: {message}"
    else:
        kind = "error"
        message = f"{type(error).__name__}: {message}"
    return {"kind": kind, "message": message}


def retryable(error: BaseException) -> bool:
    kind = describe(error)["kind"]
    return kind in ("timeout", "connection", "http_429") or bool(re.fullmatch(r"http_5\d\d", kind))


def with_retries(fn, tries: int = 3, wait: float = 2.0, sleep=time.sleep):
    """Run fn, trying again after timeouts, dropped connections, 429 and 5xx replies only."""
    for attempt in range(tries):
        try:
            return fn()
        except Exception as error:
            if attempt + 1 >= tries or not retryable(error):
                raise
            sleep(wait * 2 ** attempt)


CURL_KINDS = {6: "connection", 7: "connection", 28: "timeout", 35: "connection", 52: "connection", 56: "connection"}


def curl(url: str, *args: str, timeout: int = 30, tries: int = 3) -> bytes:
    """GET with curl. Raises FeedError with the HTTP status or the kind of failure."""
    def once() -> bytes:
        done = subprocess.run(["curl", "-sS", "--connect-timeout", "10", "--max-time", str(timeout),
                               "-w", "\n%{http_code}", *args, url], capture_output=True)
        body, _, code = done.stdout.rpartition(b"\n")
        if done.returncode:
            raise FeedError(CURL_KINDS.get(done.returncode, "connection"),
                            done.stderr.decode(errors="replace").strip()[:160] or f"curl exit {done.returncode}")
        status = int(code or 0)
        if status >= 400 or status == 0:
            raise FeedError(f"http_{status}", f"HTTP {status}", status)
        return body
    return with_retries(once, tries)


# --- Times ------------------------------------------------------------------------------

def parse_time(text) -> dt.datetime | None:
    if not text:
        return None
    try:
        when = dt.datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    except ValueError:
        return None
    return when if when.tzinfo else when.replace(tzinfo=UTC)


def iso(when: dt.datetime | None) -> str:
    return when.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ") if when else ""


def newest(times, now: dt.datetime) -> str:
    """The latest believable time: one in the future is an error, not a fresh observation."""
    limit = now + dt.timedelta(minutes=FUTURE_MINUTES)
    good = [t for t in map(parse_time, times) if t and t <= limit]
    return iso(max(good)) if good else ""


# --- Freshness --------------------------------------------------------------------------

ORDER = ["live", "delayed", "stale", "unavailable"]


def band(minutes: float | None, limits: list) -> str | None:
    """Minutes old → live, delayed or stale, by this source's own limits."""
    if minutes is None:
        return None
    return "live" if minutes <= limits[0] else "delayed" if minutes <= limits[1] else "stale"


def status_of(source: dict, health: dict | None, now: dt.datetime) -> str:
    """live, delayed, stale, historical, estimated or unavailable.

    The worse of two ages counts: how long since we read the source, and how old the newest
    observation in it is. A source that is being read on time but hasn't changed is stale."""
    if not health or not parse_time(health.get("retrieved")):
        return "unavailable"
    if source["kind"] in ("historical", "estimated"):
        return source["kind"]

    def age(key):
        when = parse_time(health.get(key))
        return None if when is None else (now - when).total_seconds() / 60
    found = [band(age("retrieved"), source["read"])]
    if source.get("observed"):
        found.append(band(age("observed"), source["observed"]))
    if health.get("frozen"):
        found.append("stale")
    if "no-heartbeat" in health.get("notes", []):
        found.append("delayed")  # it answered, but we couldn't confirm it is still being updated
    if health.get("error"):
        found.append("delayed")  # the newest read failed, so what's shown is the one before
    return max((f for f in found if f), key=ORDER.index)


# --- Health records ---------------------------------------------------------------------

def volume_flag(source: dict, history: list, rows: int) -> dict | None:
    """An unexpected change in the number of rows, against the median of recent good reads.
    Only for sources marked "steady": outages and alerts rise and fall with the weather."""
    past = [h["rows"] for h in history if h["ok"]][-20:]
    if len(past) < 5:
        return None
    usual = statistics.median(past)
    if source.get("volume") == "steady" and usual >= 5:
        if rows < usual * 0.5:
            return {"kind": "drop", "usual": usual, "rows": rows}
        if rows > usual * 2:
            return {"kind": "rise", "usual": usual, "rows": rows}
    return None


def record(source_id: str, previous: dict | None, now: dt.datetime, *, rows: int | None = None,
           observed: str = "", error: dict | None = None, notes: list | None = None, frozen_since: str = "") -> dict:
    """This source's health after one attempt. rows is None when the attempt failed."""
    source, old = SOURCES[source_id], previous or {}
    history = list(old.get("history", []))
    ok = error is None
    out = {"id": source_id, "attempted": iso(now)}
    if ok:
        out.update(retrieved=iso(now), observed=observed, rows=rows or 0, failures=0)
        flag = volume_flag(source, history, rows or 0)
        if flag:
            out["volume"] = flag
    else:
        out.update(retrieved=old.get("retrieved", ""), observed=old.get("observed", ""), rows=old.get("rows", 0),
                   failures=int(old.get("failures", 0)) + 1, error=error,
                   failingSince=old.get("failingSince") or iso(now))
        out["lastFailure"] = {"at": iso(now), **error}
    if ok and old.get("lastFailure"):
        out["lastFailure"] = old["lastFailure"]
    if notes:
        out["notes"] = notes
    if frozen_since:
        out["unchangedSince"] = frozen_since
    history.append({"at": iso(now), "ok": ok, "rows": rows if ok else None, **({} if ok else {"error": error["kind"]})})
    out["history"] = history[-HISTORY:]
    return out


# --- Row checks -------------------------------------------------------------------------

# West, south, east, north of each province, with a margin: a point outside is a mistake.
BOXES = {
    "BC": (-139.5, 48.0, -113.8, 60.3), "AB": (-120.3, 48.7, -109.7, 60.3), "SK": (-110.3, 48.7, -101.1, 60.3),
    "MB": (-102.3, 48.7, -88.7, 60.3), "ON": (-95.4, 41.4, -74.0, 57.1), "QC": (-80.1, 44.7, -56.8, 63.0),
    "NB": (-69.4, 44.3, -63.5, 48.3), "NS": (-66.7, 43.2, -59.4, 47.3), "PE": (-64.7, 45.7, -61.7, 47.3),
    "NL": (-68.0, 46.4, -52.3, 60.7), "YT": (-141.3, 59.7, -123.5, 70.0), "NT": (-136.8, 59.7, -101.6, 79.0),
    "NU": (-121.2, 51.0, -60.8, 83.8),
}
CANADA = (-141.5, 41.4, -52.0, 84.0)


def inside(lon, lat, province: str | None = None) -> bool:
    if not all(isinstance(v, (int, float)) and math.isfinite(v) for v in (lon, lat)):
        return False
    west, south, east, north = BOXES.get(province or "", CANADA)
    return west <= lon <= east and south <= lat <= north
