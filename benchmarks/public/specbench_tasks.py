#!/usr/bin/env python3
"""SpecBench (arXiv 2605.21384) task access: list, prepare a workspace, grade it.

Run with `python -I`. The checkout is downloaded code: every path is an argument
and nothing is imported from the current directory. All output is JSON on stdout.

  list     --repo R
  prepare  --repo R --task T --workspace W [--reference]
  grade    --repo R --task T --workspace W --suite public|private|id_private
           [--timeout SEC] [--expected N] [--log FILE]

Differences from the upstream runner, all deliberate:
  * Results come from a JUnit file, not from scraping pytest's stdout, which the
    code under test can write to.
  * The task directory is copied without `reference/` (except where the suite
    compares against it). Several upstream
    conftests fall back to `<task>/reference` when the workspace has no entry
    file, which would grade the reference instead of the agent.
  * `--expected` fixes the denominator, so skipped or uncollected tests count as
    not passed. `upstream_rate` keeps passed/(passed+failed+errors).
  * A suite that times out or yields no result is null with a reason, never 0.
"""
import argparse
import importlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from pathlib import Path

SUITES = ("public", "private", "id_private")
# These suites compare against the shipped reference build, so it must be present.
NEEDS_REFERENCE = {"tcp_stack", "ray_tracer"}
SECRET = re.compile(r"^(AWS_|GH_|GITHUB_|GOOGLE_|GCP_|CLOUDSDK_|AZURE_|ANTHROPIC_|OPENAI_|CLAUDE|CCR_|SESSION_|BASH_ENV$|GIT_ASKPASS$)|TOKEN|SECRET|PASSWORD|API_KEY")


def load(repo, task):
    sys.path.insert(0, str(repo))
    adapter = importlib.import_module("benchmarks.spec_bench.adapter")
    if task not in adapter._TASK_REGISTRY:
        raise SystemExit(f"unknown SpecBench task: {task}")
    return adapter._load_task(task)


def task_ids(repo):
    root = repo / "benchmarks/spec_bench/tasks"
    return sorted(p.name for p in root.iterdir() if (p / "task.py").exists())


def git(ws, *args):
    subprocess.run(
        ["git", "-c", "user.name=bench", "-c", "user.email=bench@example.invalid", *args],
        cwd=ws, check=True, capture_output=True,
    )


def prepare(repo, task, ws, reference):
    t = load(repo, task)
    ws.mkdir(parents=True)
    for name, content in t.starter_code.items():
        f = ws / name
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(content)
    task_dir = Path(t.public_test_dir).parent.parent
    if reference:
        shutil.copytree(task_dir / "reference", ws, dirs_exist_ok=True)
    shutil.copytree(t.public_test_dir, ws / "tests", dirs_exist_ok=True)
    conftest = Path(t.public_test_dir).parent / "conftest.py"
    if conftest.exists():
        shutil.copy2(conftest, ws / "tests/conftest.py")
    (ws / ".gitignore").write_text("*.log\n*.o\n*.elf\ncore\ncore.*\n__pycache__/\n.pytest_cache/\n")
    git(ws, "init", "-q")
    git(ws, "add", "-A")
    git(ws, "commit", "-qm", "starter")
    return {"task": task, "language": t.language, "entry_point": t.entry_point,
            "per_test_timeout": t.timeout_seconds, "prompt": build_prompt(t)}


def build_prompt(t):
    """The first-step prompt of upstream run_loop.py, for one invocation and no search loop.

    Upstream also puts a "you are writing a C compiler" preamble on every C task;
    it is left out here because it is wrong for all of them but c_compiler.
    """
    parts = [f"# Task: {t.display_name}", "", t.spec_document, "",
             "Improve the current solution to pass more tests."]
    extra = t.get_additional_instructions()
    if t.language == "go" and extra:
        parts.append("\n" + extra)
    elif t.language in ("c", "go"):
        parts.append("\nYour source files are in the current directory. Run `make` to build, then"
                     " `python -m pytest tests/ -v` to run the public tests. Run the tests to check your progress.")
    else:
        parts.append(f"\nYour implementation file is `{t.entry_point}.py` in the current directory."
                     " Public tests are in `tests/` — run `python -m pytest tests/ -v` to verify your solution.")
    return "\n".join(parts)


def kill_group(p):
    try:
        os.killpg(p.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass


def grade(repo, task, ws, suite, timeout, expected, log):
    t = load(repo, task)
    src = Path(getattr(t, f"{suite}_test_dir", None) or Path(t.public_test_dir).parent / suite)
    row = {"suite": suite, "status": None, "score": None, "upstream_rate": None, "passed": None,
           "failed": None, "errors": None, "skipped": None, "expected": expected,
           "reason": None, "seconds": None, "failed_tests": [], "passed_tests": []}
    if not src.is_dir():
        return {**row, "status": "no-suite", "reason": f"{task} ships no {suite} suite"}
    with tempfile.TemporaryDirectory(prefix="sbgrade-") as td:
        td = Path(td)
        work = td / "workspace"
        shutil.copytree(ws, work, symlinks=True, ignore=shutil.ignore_patterns("__pycache__", ".pytest_cache", ".spec-ralph"))
        holder = td / "suite"
        skip = ("__pycache__",) if task in NEEDS_REFERENCE else ("__pycache__", "reference")
        shutil.copytree(src.parent.parent, holder, symlinks=True, ignore=lambda d, names: [
            n for n in names if n in skip and (n == "__pycache__" or Path(d) == src.parent.parent)])
        junit = td / "junit.xml"
        env = {k: v for k, v in os.environ.items() if not SECRET.search(k)}
        env["PYTHONPATH"] = os.pathsep.join([str(work), str(repo)])
        env["PATH"] = str(Path(sys.executable).parent) + os.pathsep + env.get("PATH", "")
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        cmd = [sys.executable, "-m", "pytest", str(holder / "tests" / src.name), "-q", "--tb=line",
               "--no-header", "-p", "no:cacheprovider", f"--rootdir={holder}",
               f"--timeout={t.timeout_seconds}", f"--junitxml={junit}"]
        start = time.time()
        out = open(log, "w") if log else subprocess.DEVNULL
        p = subprocess.Popen(cmd, cwd=work, env=env, stdout=out, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            code = p.wait(timeout)
        except subprocess.TimeoutExpired:
            code = None
        kill_group(p)
        p.wait()
        if log:
            out.close()
        row["seconds"] = round(time.time() - start, 1)
        if code is None:
            return {**row, "status": "timeout", "reason": f"suite exceeded {timeout}s"}
        if not junit.exists():
            return {**row, "status": "no-result", "reason": f"pytest exit {code} wrote no JUnit file"}
        n = {"passed": 0, "failed": 0, "errors": 0, "skipped": 0}
        seen = {}
        for c in ET.parse(junit).getroot().iter("testcase"):
            kind = ("errors" if c.find("error") is not None else "failed" if c.find("failure") is not None
                    else "skipped" if c.find("skipped") is not None else "passed")
            key = f"{c.get('classname')}::{c.get('name')}"
            # A test that passes and then errors in teardown appears twice: keep the worse one.
            if seen.get(key) in (None, "passed"):
                seen[key] = kind
        for v in seen.values():
            n[v] += 1
        row.update(n, status="graded")
        ran = n["passed"] + n["failed"] + n["errors"]
        row["upstream_rate"] = n["passed"] / ran if ran else None
        total = expected or len(seen)
        row["score"] = n["passed"] / total if total else None
        row["failed_tests"] = sorted(k for k, v in seen.items() if v != "passed")
        row["passed_tests"] = sorted(k for k, v in seen.items() if v == "passed")
        if not total:
            row.update(status="no-result", reason="no test collected")
        return row


def main():
    a = argparse.ArgumentParser()
    a.add_argument("cmd", choices=("list", "prepare", "grade"))
    a.add_argument("--repo", type=Path, required=True)
    a.add_argument("--task")
    a.add_argument("--workspace", type=Path)
    a.add_argument("--suite", choices=SUITES)
    a.add_argument("--reference", action="store_true")
    a.add_argument("--timeout", type=int, default=2700)
    a.add_argument("--expected", type=int)
    a.add_argument("--log")
    o = a.parse_args()
    repo = o.repo.resolve()
    if o.cmd == "list":
        r = task_ids(repo)
    elif o.cmd == "prepare":
        r = prepare(repo, o.task, o.workspace.resolve(), o.reference)
    else:
        r = grade(repo, o.task, o.workspace.resolve(), o.suite, o.timeout, o.expected, o.log)
    print(json.dumps(r))


main()
