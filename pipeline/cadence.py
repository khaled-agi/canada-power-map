"""Start the next collection. Runs at the end of each "Live grid events" run, after the wait timer
of the `pipeline-cadence` environment, and at the end of each resilience run as a watchdog.

Three rules keep it from running away:
  - it does nothing if a newer live run exists, so there is never more than one chain;
  - it does nothing if hardly any time has passed, which means the wait timer isn't set up;
  - runs already queued or in progress are never doubled."""
import datetime as dt, json, os, subprocess, sys

LIVE, RESILIENCE = "live.yml", "resilience.yml"
MIN_MINUTES = 8          # less than this since the run started: no wait timer
RESILIENCE_MINUTES = 28  # weather, water and roads change hourly: every second live run
OVERDUE_MINUTES = 40     # the watchdog's idea of a broken live chain


def decide(now, runs: dict, me: int | None) -> tuple[list, str]:
    """(workflows to start, why). runs: workflow → its latest runs, newest first."""
    minutes = lambda run: (now - dt.datetime.fromisoformat(run["created_at"].replace("Z", "+00:00"))).total_seconds() / 60
    busy = lambda name: any(r["status"] != "completed" and r["id"] != me for r in runs[name])
    resilience_due = not busy(RESILIENCE) and (not runs[RESILIENCE] or minutes(runs[RESILIENCE][0]) >= RESILIENCE_MINUTES)
    if me is None:  # watchdog
        due = not runs[LIVE] or minutes(runs[LIVE][0]) >= OVERDUE_MINUTES
        return ([LIVE], "the live chain had stopped") if due else ([], "the live chain is running")
    mine = next((r for r in runs[LIVE] if r["id"] == me), None)
    if mine is None or runs[LIVE][0]["id"] != me:
        return [], "a newer live run carries on from here"
    if minutes(mine) < MIN_MINUTES:
        return [], "::warning::The pipeline-cadence environment has no wait timer, so only GitHub's slow schedule is running. See docs/data-pipelines.md."
    return [LIVE] + ([RESILIENCE] if resilience_due else []), "on time"


def bad_machine(layers: dict) -> bool:
    """Several sources timed out at once, for the first time: more likely this runner's network
    than all of them, so one more try from another machine is worth it. Never twice in a row."""
    first = [k for k, v in layers.items() if (v.get("health", {}).get("error") or {}).get("kind") in ("timeout", "connection")
             and v["health"].get("failures") == 1]
    return len(first) >= 3


def gh(*args: str) -> str:
    return subprocess.run(["gh", "api", *args], capture_output=True, text=True, check=True).stdout


def main() -> None:
    watchdog = "--watchdog" in sys.argv
    runs = {name: json.loads(gh(f"repos/{{owner}}/{{repo}}/actions/workflows/{name}/runs?branch=main&per_page=10"))["workflow_runs"]
            for name in (LIVE, RESILIENCE)}
    start, why = decide(dt.datetime.now(dt.timezone.utc), runs, None if watchdog else int(os.environ["GITHUB_RUN_ID"]))
    print(why)
    if watchdog and "--resilience" in sys.argv:
        layers = json.loads(open(sys.argv[sys.argv.index("--resilience") + 1], encoding="utf-8").read()).get("layers", {})
        if bad_machine(layers):
            print("several sources timed out together: trying once more on another machine")
            start.append(RESILIENCE)
    for name in start:
        gh(f"repos/{{owner}}/{{repo}}/actions/workflows/{name}/dispatches", "-f", "ref=main")
        print("started", name)


if __name__ == "__main__":
    main()
