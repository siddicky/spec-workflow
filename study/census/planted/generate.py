#!/usr/bin/env python3
"""Planted repositories for the stale-approval census.

Creates real local git repositories with known histories, records what GH Archive
would have published about them, and writes hour files plus truth.json.
Expected labels are stated per scenario from DEFINITION.md, not computed by any
labelling code.
Usage: python3 generate.py OUTDIR
"""
import datetime as dt, gzip, json, os, shutil, subprocess, sys

ERAS = {  # era -> (first day used, trimmed payloads)
    "2021": (dt.datetime(2021, 3, 2, 9), False),
    "2025": (dt.datetime(2025, 9, 9, 9), False),
    "2026": (dt.datetime(2026, 3, 3, 9), True),
}
API = "https://api.github.com/repos/"


class World:
    """One scenario instance: git repo(s), a clock and the emitted events."""
    seq = 0

    def __init__(self, root, events, case_no, era):
        self.events, self.era = events, era
        start, self.trimmed = ERAS[era]
        self.t = start + dt.timedelta(minutes=7 * case_no)
        self.base_repo = 900000000 + case_no * 10
        self.number = 100 + case_no
        self.root = os.path.join(root, "case%03d" % case_no)
        self.repos = {}
        self.branch = "feature/case-%d" % case_no
        self.merged_sha = None
        self._init(self.base_repo, "planted/case%03d" % case_no)
        self.head_repo = self.base_repo
        self.commit("base", "README", "base\n", "Initial commit")
        self.git("branch", "-M", "main")
        self.push("main")

    # ---- git
    def _init(self, rid, name, clone_from=None):
        d = os.path.join(self.root, str(rid))
        if clone_from:
            subprocess.run(["git", "clone", "-q", self.repos[clone_from]["dir"], d], check=True)
            pushed = set(self.repos[clone_from]["pushed"])
        else:
            os.makedirs(d)
            subprocess.run(["git", "init", "-q", d], check=True)
            pushed = set()
        self.repos[rid] = dict(dir=d, name=name, pushed=pushed, refs={})

    def git(self, *a, rid=None):
        rid = rid or getattr(self, "head_repo", self.base_repo)
        stamp = self.t.strftime("%Y-%m-%dT%H:%M:%S+0000")
        env = dict(os.environ, GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_NOSYSTEM="1",
                   GIT_AUTHOR_NAME="Planted Author", GIT_AUTHOR_EMAIL="a@example.invalid",
                   GIT_COMMITTER_NAME="Planted Author", GIT_COMMITTER_EMAIL="a@example.invalid",
                   GIT_AUTHOR_DATE=getattr(self, "author_date", None) or stamp, GIT_COMMITTER_DATE=stamp)
        return subprocess.run(["git", "-C", self.repos[rid]["dir"], *a], check=True, env=env,
                              capture_output=True, text=True).stdout.strip()

    def tick(self, s=60):
        self.t += dt.timedelta(seconds=s)

    def commit(self, fname, path, text, msg, rid=None):
        rid = rid or getattr(self, "head_repo", self.base_repo)
        self.tick(5)
        with open(os.path.join(self.repos[rid]["dir"], path), "w") as f:
            f.write(text)
        self.git("add", path, rid=rid)
        self.git("commit", "-q", "-m", msg, rid=rid)
        return self.sha("HEAD", rid)

    def sha(self, ref="HEAD", rid=None):
        return self.git("rev-parse", ref, rid=rid)

    def tip(self):
        return self.repos[self.head_repo]["refs"][self.branch]

    # ---- events
    def now(self):
        return self.t.strftime("%Y-%m-%dT%H:%M:%SZ")

    def emit(self, typ, rid, payload):
        World.seq += 1
        e = {"id": str(50000000000 + World.seq), "type": typ,
             "actor": {"id": 1, "login": "planted", "display_login": "planted", "gravatar_id": "",
                       "url": "https://api.github.com/users/planted", "avatar_url": ""},
             "repo": {"id": rid, "name": self.repos[rid]["name"], "url": API + self.repos[rid]["name"]},
             "payload": payload, "public": True, "created_at": self.now()}
        self.events.append(e)
        return e

    def push(self, branch=None, rid=None):
        rid = rid or getattr(self, "head_repo", self.base_repo)
        branch = branch or self.branch
        self.tick()
        R = self.repos[rid]
        head = self.sha(branch, rid)
        before = R["refs"].get(branch)
        if before:
            shas = self.git("rev-list", "--reverse", "%s..%s" % (before, head), rid=rid).split()
        else:
            shas = [s for s in self.git("rev-list", "--reverse", head, rid=rid).split() if s not in R["pushed"]]
        commits = []
        for s in shas:
            name, email, msg = self.git("show", "-s", "--format=%an%x00%ae%x00%B", s, rid=rid).split("\0")
            commits.append({"sha": s, "author": {"name": name, "email": email}, "message": msg.strip(),
                            "distinct": s not in R["pushed"], "url": API + R["name"] + "/commits/" + s})
        distinct = sum(c["distinct"] for c in commits)
        R["pushed"].update(self.git("rev-list", head, rid=rid).split())
        R["refs"][branch] = head
        p = {"push_id": 7000000000 + World.seq, "ref": "refs/heads/" + branch, "head": head,
             "before": before or "0" * 40}
        if self.era != "2021":
            p["repository_id"] = rid
        if not self.trimmed:
            p.update(size=len(commits), distinct_size=distinct, commits=commits[-20:])
        return self.emit("PushEvent", rid, p)

    def _side(self, rid, ref, sha):
        R = self.repos[rid]
        repo = {"id": rid, "url": API + R["name"], "name": R["name"].split("/")[1]}
        d = {"ref": ref, "sha": sha, "repo": repo}
        if not self.trimmed:
            repo.update(full_name=R["name"], private=False)
            d["label"] = "%s:%s" % (R["name"].split("/")[0], ref)
        return d

    def pr_obj(self, merged=None, closed=False):
        name = self.repos[self.base_repo]["name"]
        head_sha = self.merged_sha or self.tip()
        o = {"url": "%s%s/pulls/%d" % (API, name, self.number), "id": self.base_repo + 7, "number": self.number,
             "head": self._side(self.head_repo, self.branch, head_sha),
             "base": self._side(self.base_repo, "main", self.repos[self.base_repo]["refs"]["main"])}
        if not self.trimmed:
            o.update(state="closed" if closed else "open", title="Planted", body=None,
                     user={"login": "planted", "id": 1, "type": "User"}, created_at=self.created,
                     updated_at=self.now(), closed_at=self.now() if closed else None,
                     merged_at=self.now() if merged else None, merge_commit_sha=None, draft=False)
        return o

    def open(self):
        self.tick()
        self.created = self.now()
        self.emit("PullRequestEvent", self.base_repo,
                  {"action": "opened", "number": self.number, "pull_request": self.pr_obj()})

    def review(self, state="approved", commit=None, action="created", rid=None, submitted=None, gap=60):
        self.tick(gap)
        rid = rid or (8000000000 + World.seq)
        sub = submitted or self.now()
        commit = commit or self.tip()
        r = {"id": rid, "node_id": "PRR_planted", "user": {"login": "reviewer", "id": 2, "type": "User"},
             "body": None, "commit_id": commit, "submitted_at": sub, "state": state,
             "pull_request_url": self.pr_obj()["url"]}
        if self.era != "2021":
            r["updated_at"] = self.now()
        self.emit("PullRequestReviewEvent", self.base_repo,
                  {"action": action, "review": r, "pull_request": self.pr_obj()})
        return dict(id=rid, commit=commit, submitted=sub)

    def merge(self, method="merge"):
        self.tick()
        head = self.tip()
        if self.head_repo != self.base_repo:
            self.git("fetch", "-q", self.repos[self.head_repo]["dir"], self.branch, rid=self.base_repo)
        self.git("checkout", "-q", "main", rid=self.base_repo)
        if method == "merge":
            self.git("merge", "-q", "--no-ff", "-m", "Merge pull request #%d from planted/x" % self.number,
                     head, rid=self.base_repo)
        else:
            self.git("merge", "-q", "--squash", head, rid=self.base_repo)
            self.git("commit", "-q", "--allow-empty", "-m", "Planted (#%d)" % self.number, rid=self.base_repo)
        self.merged_sha = head
        mcs = self.sha("main", self.base_repo)
        self.push("main", self.base_repo)
        o = self.pr_obj(merged=True, closed=True)
        if self.trimmed:
            payload = {"action": "merged", "number": self.number, "pull_request": o}
        else:
            o.update(merged=True, merge_commit_sha=mcs)
            payload = {"action": "closed", "number": self.number, "pull_request": o}
        return self.emit("PullRequestEvent", self.base_repo, payload)

    def close(self):
        self.tick()
        self.merged_sha = self.tip()
        o = self.pr_obj(closed=True)
        if not self.trimmed:
            o["merged"] = False
        self.emit("PullRequestEvent", self.base_repo,
                  {"action": "closed", "number": self.number, "pull_request": o})

    # ---- common history pieces
    def start(self, fork=False):
        if fork:
            self.head_repo = self.base_repo + 1
            self._init(self.head_repo, "forker/case-fork%d" % self.head_repo, clone_from=self.base_repo)
            self.repos[self.head_repo]["refs"]["main"] = self.repos[self.base_repo]["refs"]["main"]
        self.git("checkout", "-q", "-b", self.branch)
        self.commit("f", "feature.txt", "one\n", "Add feature")
        self.push()
        self.open()

    def more(self, msg="Change behaviour", path="feature.txt", text="two\n"):
        self.commit("f", path, text, msg)
        self.push()

    def advance_main(self):
        cur = self.head_repo
        self.git("checkout", "-q", "main", rid=self.base_repo)
        self.commit("m", "other.txt", "main %s\n" % self.now(), "Unrelated work on main", rid=self.base_repo)
        self.push("main", self.base_repo)
        if cur == self.base_repo:
            self.git("checkout", "-q", self.branch)

    def fetch_main(self):
        if self.head_repo != self.base_repo:
            self.git("fetch", "-q", self.repos[self.base_repo]["dir"], "main")
            return "FETCH_HEAD"
        return "main"

    def base_merge(self, msg):
        self.advance_main()
        self.git("merge", "-q", "--no-ff", "-m", msg, self.fetch_main())
        self.push()

    def rebase(self):
        self.advance_main()
        self.git("rebase", "-q", self.fetch_main())
        self.push()


def result(a, w, stale, cause=None, already=False, note=None, in_pop=True):
    return dict(approval=a, stale=stale, cause=cause, already=already, note=note, in_pop=in_pop)


SCEN = []
def scen(f):
    SCEN.append(f)
    return f


@scen
def fresh_merge(w):
    w.start(); a = w.review(); w.merge()
    return result(a, w, False)

@scen
def squash_merge(w):
    w.start(); w.more(); a = w.review(); w.merge("squash")
    return result(a, w, False)

@scen
def new_commit_after_approval(w):
    w.start(); a = w.review(); w.more(); w.merge()
    return result(a, w, True, "new_commits")

@scen
def new_commit_then_squash(w):
    w.start(); a = w.review(); w.more(); w.merge("squash")
    return result(a, w, True, "new_commits")

@scen
def base_merged_in(w):
    w.start(); a = w.review(); w.base_merge("Merge branch 'main' into %s" % w.branch); w.merge()
    return result(a, w, True, "base_merge")

@scen
def remote_tracking_base_merge(w):
    w.start(); a = w.review(); w.base_merge("Merge remote-tracking branch 'origin/main' into %s" % w.branch); w.merge()
    return result(a, w, True, "base_merge")

@scen
def base_merge_and_new_commit(w):
    w.start(); a = w.review(); w.base_merge("Merge branch 'main' into %s" % w.branch); w.more(); w.merge()
    return result(a, w, True, "new_commits")

@scen
def rebase_no_change(w):
    w.start(); a = w.review(); w.rebase(); w.merge()
    return result(a, w, True, "rebase_same_commits")

@scen
def rebase_plus_new_commit(w):
    w.start(); a = w.review(); w.rebase(); w.more(); w.merge()
    return result(a, w, True, "new_commits")

@scen
def force_push_with_change(w):
    w.start(); a = w.review()
    w.commit("f", "feature.txt", "rewritten\n", "Fixup")
    w.git("reset", "-q", "--soft", "HEAD~2"); w.git("commit", "-q", "-m", "Add feature, rewritten")
    w.push(); w.merge()
    return result(a, w, True, "new_commits")

@scen
def amend_same_message_changed_content(w):
    w.start(); a = w.review()
    with open(os.path.join(w.repos[w.head_repo]["dir"], "feature.txt"), "w") as f:
        f.write("sneaky\n")
    w.tick(); w.git("add", "feature.txt"); w.git("commit", "-q", "--amend", "--no-edit"); w.push(); w.merge()
    return result(a, w, True, "rebase_same_commits",
                  note="content changed; the definition labels it rebase_same_commits")

@scen
def approval_on_outdated_commit(w):
    w.start(); old = w.tip(); w.more(); a = w.review(commit=old); w.merge()
    return result(a, w, True, "untraced", already=True, note="no push between approval and merge")

@scen
def outdated_approval_then_push(w):
    w.start(); old = w.tip(); w.more(); a = w.review(commit=old); w.more("Third", text="three\n"); w.merge()
    return result(a, w, True, "new_commits", already=True)

@scen
def two_approvals_second_fresh(w):
    w.start(); w.review(); w.more(); a = w.review(); w.merge()
    return result(a, w, False)

@scen
def two_approvals_latest_on_old_commit(w):
    w.start(); old = w.tip(); w.more(); w.review(); a = w.review(commit=old); w.merge()
    return result(a, w, True, "untraced", already=True)

@scen
def dismissed_then_reapproved(w):
    w.start(); r = w.review(); w.more()
    w.review("dismissed", r["commit"], "dismissed", r["id"], r["submitted"]); a = w.review(); w.merge()
    return result(a, w, False)

@scen
def dismissed_not_reapproved(w):
    w.start(); a = w.review(); w.more()
    w.review("dismissed", a["commit"], "dismissed", a["id"], a["submitted"]); w.merge()
    return result(a, w, True, "new_commits", note="definition ignores dismissal; a dismissed approval still counts")

@scen
def review_never_merged(w):
    w.start(); a = w.review(); w.more(); w.close()
    return result(a, w, None, in_pop=False)

@scen
def comment_review_only(w):
    w.start(); a = w.review("commented"); w.merge()
    return result(a, w, None, in_pop=False)

@scen
def changes_requested_after_approval(w):
    w.start(); a = w.review(); w.more(); w.review("changes_requested"); w.merge()
    return result(a, w, True, "new_commits", note="later changes_requested is ignored by the definition")

@scen
def duplicate_events(w):
    n = len(w.events); w.start(); a = w.review(); w.more(); w.merge()
    w.events.extend([dict(e) for e in w.events[n:]])
    return result(a, w, True, "new_commits")

@scen
def events_out_of_order(w):
    n = len(w.events); w.start(); a = w.review(); w.more(); w.merge()
    w.events[n:] = w.events[n:][::-1]
    return result(a, w, True, "new_commits")

@scen
def review_event_published_late(w):
    w.start(); first = w.tip(); w.tick(); sub = w.now(); w.more()
    a = w.review(commit=first, submitted=sub, gap=4000); w.merge()
    # the review event is published after the push, so its head already differs
    return result(a, w, True, "new_commits", already=True,
                  note="late event: already_stale read from the event head although fresh when given")

@scen
def from_fork_fresh(w):
    w.start(fork=True); a = w.review(); w.merge()
    return result(a, w, False)

@scen
def from_fork_new_commit_with_decoy(w):
    w.start(fork=True); a = w.review(); w.more()
    w.git("fetch", "-q", w.repos[w.head_repo]["dir"], w.branch, rid=w.base_repo)
    w.git("branch", "-f", w.branch, "main", rid=w.base_repo); w.push(w.branch, w.base_repo)
    w.merge()
    return result(a, w, True, "new_commits", note="base repo has a branch of the same name that must be ignored")

@scen
def from_fork_base_merge(w):
    w.start(fork=True); a = w.review(); w.base_merge("Merge branch 'main' into %s" % w.branch); w.merge()
    return result(a, w, True, "new_commits",
                  note="upstream commits are new to the fork (distinct), so the literal rule gives new_commits")

@scen
def merge_before_approval(w):
    w.start(); w.merge(); a = w.review(commit=w.merged_sha)
    return result(a, w, None, in_pop=False)

@scen
def approval_before_and_after_merge(w):
    w.start(); a = w.review(); w.merge(); w.review(commit=w.merged_sha)
    return result(a, w, False)

@scen
def edited_review(w):
    w.start(); a = w.review(); w.more()
    w.review("approved", a["commit"], "updated", a["id"], a["submitted"]); w.merge()
    return result(a, w, True, "new_commits")

@scen
def twenty_five_commits_after_approval(w):
    w.start(); a = w.review()
    for i in range(25):
        w.commit("f", "feature.txt", "v%d\n" % i, "Step %d" % i)
    w.push(); w.merge()
    return result(a, w, True, "new_commits", note="commit list truncated at 20")

@scen
def reset_to_earlier_commit(w):
    w.start(); first = w.tip(); w.more(); a = w.review()
    w.git("reset", "-q", "--hard", first); w.push(); w.merge()
    return result(a, w, True, "base_merge",
                  note="no new commit: the literal table gives base_merge (vacuous truth); wrong in substance")

@scen
def approved_in_previous_month(w):
    w.start(); a = w.review(); w.more(); w.t += dt.timedelta(days=31); w.merge()
    return result(a, w, None, in_pop=False)


def main(out):
    repos = os.path.join(out, "repos")
    hours_dir = os.path.join(out, "hours")
    for d in (repos, hours_dir):
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(d)
    events, truth, case = [], [], 0
    for era in ERAS:
        for f in SCEN:
            case += 1
            w = World(repos, events, case, era)
            r = f(w)
            cause, stale = r["cause"], r["stale"]
            if stale and w.trimmed:
                cause = "untraced"
            truth.append(dict(case=case, scenario=f.__name__, era=era, repo_id=w.base_repo, number=w.number,
                              head_repo_id=w.head_repo, in_population=r["in_pop"],
                              approved_sha=r["approval"]["commit"] if r["in_pop"] else None,
                              merged_sha=w.merged_sha if r["in_pop"] else None,
                              stale=stale, already_stale=r["already"] if r["in_pop"] else None,
                              cause=cause if stale else None, note=r["note"]))
    files = {}
    for e in events:  # generation order is kept inside an hour unless a scenario reorders it
        t = dt.datetime.strptime(e["created_at"], "%Y-%m-%dT%H:%M:%SZ")
        files.setdefault("%s-%d" % (t.date().isoformat(), t.hour), []).append(e)
    for name, es in files.items():
        with open(os.path.join(hours_dir, name + ".json.gz"), "wb") as raw:
            with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as g:
                for e in es:
                    g.write((json.dumps(e, separators=(",", ":")) + "\n").encode())
    json.dump(truth, open(os.path.join(out, "truth.json"), "w"), indent=1)
    print(len(truth), "cases,", len(events), "events,", len(files), "hour files")


if __name__ == "__main__":
    main(os.path.abspath(sys.argv[1]))
