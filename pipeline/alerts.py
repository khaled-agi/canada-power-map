"""Open, update and close one GitHub issue per source that keeps failing.

Usage: alerts.py <live folder> <resilience folder> [--apply]
Without --apply it only prints what it would do. With it, issues are managed with the gh command
and the workflow's own token, so the repository owner gets GitHub's usual notifications.

A source gets an issue when any of these last:
  failing    four reads in a row have failed, over at least two hours
  frozen     the feed hasn't changed for two days while listing outages
  outdated   it is being read, but its newest data is past this source's own limit
  volume     two reads in a row returned far fewer or far more records than usual
  overdue    the collection itself hasn't run for three hours
The issue is closed, with a comment, once the source is healthy again."""
import datetime as dt, json, subprocess, sys
from pathlib import Path

from feedkit import SOURCES, band, parse_time

UTC = dt.timezone.utc
LABEL = "data-source"
FAILURES, FAILING_HOURS, OVERDUE_HOURS = 4, 2, 3
MARK = "<!-- source:{} -->"


def problem(source: dict, h: dict | None, now: dt.datetime) -> tuple[str, str] | None:
    """(kind, one line saying what is wrong), or None when nothing needs attention."""
    if not h:
        return None
    since = parse_time(h.get("failingSince"))
    if h.get("failures", 0) >= FAILURES and since and (now - since).total_seconds() >= FAILING_HOURS * 3600:
        e = h["error"]
        return "failing", f"{h['failures']} reads in a row have failed since {h['failingSince']} ({e['kind']}: {e['message']})."
    if h.get("error"):
        return None  # a short failure: wait
    if h.get("frozen"):
        return "frozen", f"The feed has listed exactly the same outages since {h['unchangedSince']}."
    observed, read = parse_time(h.get("observed")), parse_time(h.get("retrieved"))
    # Against the time we read it: if our own collection is late, that isn't the source's fault.
    if source.get("observed") and observed and read and band((read - observed).total_seconds() / 60, source["observed"]) == "stale":
        return "outdated", f"It is being read, but its newest data is from {h['observed']}."
    flags = h.get("volume")
    previous = [x["rows"] for x in h["history"][:-1] if x["ok"]][-1:]
    if flags and previous and (previous[0] < flags["usual"] * .5 or previous[0] > flags["usual"] * 2):
        return "volume", f"It returned {flags['rows']} records; {flags['usual']:.0f} is usual."
    return None


def find(live: dict, resilience: dict, now: dt.datetime) -> dict:
    """Every source with a problem: {id: (kind, text)}."""
    found = {}
    for s in live.get("sources", []):
        p = problem(SOURCES[s["id"]], s.get("health"), now)
        if p:
            found[s["id"]] = p
    for key, layer in resilience.get("layers", {}).items():
        p = problem(SOURCES[key], layer.get("health"), now) if key in SOURCES else None
        if p:
            found[key] = p
    for key, name, d in (("collector-power", "Outage collection", live), ("collector-resilience", "Weather, water, road and internet collection", resilience)):
        at = parse_time(d.get("updated"))
        if at and (now - at).total_seconds() > OVERDUE_HOURS * 3600:
            found[key] = ("overdue", f"{name} last ran at {d['updated']}.")
    return found


def body(key: str, kind: str, text: str, now: dt.datetime) -> str:
    s = SOURCES.get(key)
    lines = [MARK.format(key), f"<!-- kind:{kind} -->", text, ""]
    if s:
        lines += [f"- Source: [{s['label']['en']}]({s['page']})", f"- Endpoint: `{s['endpoint']}`", f"- Coverage: {s['coverage']['en']}", ""]
    lines += ["The site keeps showing the last good data with its real age, and doesn't treat the gap as normal conditions.",
              "See the [data status page](https://khaled-agi.github.io/canada-power-map/status.html).", "",
              f"Opened automatically {now:%Y-%m-%d %H:%M} UTC. It closes by itself when the source recovers."]
    return "\n".join(lines)


def title(key: str, kind: str) -> str:
    name = SOURCES[key]["label"]["en"] if key in SOURCES else {"collector-power": "Outage collection", "collector-resilience": "Resilience collection"}[key]
    what = {"failing": "can't be read", "frozen": "has stopped updating", "outdated": "is out of date",
            "volume": "returned an unusual amount of data", "overdue": "hasn't run on time"}[kind]
    return f"Data source: {name} {what}"


def plan(found: dict, issues: list, now: dt.datetime) -> list:
    """What to do: [("open", key, title, body) | ("update", number, title, comment) | ("close", number, comment)]."""
    existing = {}
    for issue in issues:
        for key in [*SOURCES, "collector-power", "collector-resilience"]:
            if MARK.format(key) in (issue.get("body") or ""):
                existing.setdefault(key, issue)
    actions = []
    for key, (kind, text) in sorted(found.items()):
        if key not in existing:
            actions.append(("open", key, title(key, kind), body(key, kind, text, now)))
        elif existing[key]["title"] != title(key, kind):  # only when the problem changes: no hourly comments
            actions.append(("update", existing[key]["number"], title(key, kind), text))
    for key, issue in existing.items():
        if key not in found:
            actions.append(("close", issue["number"], "Healthy again: closing."))
    return actions


def gh(*args: str) -> str:
    done = subprocess.run(["gh", "api", *args], capture_output=True, text=True)
    if done.returncode:
        raise RuntimeError(done.stderr.strip()[:300])
    return done.stdout


def main() -> None:
    folders = [Path(a) for a in sys.argv[1:] if not a.startswith("--")]
    def load(folder: Path, name: str) -> dict:
        path = folder / name
        return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    live, resilience = load(folders[0], "live.json"), load(folders[1], "resilience.json")
    now = dt.datetime.now(UTC)
    found = find(live, resilience, now)
    for key, (kind, text) in found.items():
        print(f"::warning::{key} {kind}: {text}")
    apply = "--apply" in sys.argv
    issues = json.loads(gh(f"repos/{{owner}}/{{repo}}/issues?state=open&labels={LABEL}&per_page=100")) if apply else []
    issues = [i for i in issues if "pull_request" not in i and (i.get("user") or {}).get("login") == "github-actions[bot]"]
    for action in plan(found, issues, now):
        print(("" if apply else "would ") + " ".join(map(str, action[:3])))
        if not apply:
            continue
        if action[0] == "open":
            gh("repos/{owner}/{repo}/issues", "-f", f"title={action[2]}", "-f", f"body={action[3]}", "-f", f"labels[]={LABEL}")
        elif action[0] == "update":
            gh(f"repos/{{owner}}/{{repo}}/issues/{action[1]}", "-X", "PATCH", "-f", f"title={action[2]}")
            gh(f"repos/{{owner}}/{{repo}}/issues/{action[1]}/comments", "-f", f"body={action[3]}")
        else:
            gh(f"repos/{{owner}}/{{repo}}/issues/{action[1]}/comments", "-f", f"body={action[2]}")
            gh(f"repos/{{owner}}/{{repo}}/issues/{action[1]}", "-X", "PATCH", "-f", "state=closed", "-f", "state_reason=completed")
    if not found:
        print("every source is within its limits")


if __name__ == "__main__":
    main()
