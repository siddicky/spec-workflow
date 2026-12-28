"""Hand labels for 60 sampled stale pull requests, read one by one from timelines.jsonl.
index: (definition applied by eye, what seems to have happened, one-line reason). Merges them into labels.jsonl."""
import json, random, collections
N, B, R, U = "new_commits", "base_merge", "rebase_same_commits", "untraced"
H = {
0:(N,B,"Master merged into a fork branch; upstream commits are distinct in the fork, so the literal rule says new_commits."),
1:(N,N,"'Apply suggestions from code review' and further commits pushed after approval, then main merged."),
2:(N,B,"Merge with message 'Resolved merge conflict' lacks the two prefixes; really a base merge with conflict resolution."),
3:(N,R,"Looks like a dependabot rebase, but the branch-creating push is not in the archive so the commit was never seen before."),
4:(N,N,"New CI workflow commit pushed after approval, then base merged."),
5:(B,B,"Only base commits (not distinct) and a 'Merge branch master' commit."),
6:(N,N,"New documentation commit after the last approval."),
7:(N,N,"'Fix and add tests' pushed after approval."),
8:(B,B,"Base commit plus 'Merge branch master'."),
9:(R,R,"Dependabot rebase: same message as the approved commit, on top of base commits."),
10:(U,N,"New commit pushed 15 s before the approval of the older one; no push after approval, so definition says untraced."),
11:(B,B,"Base commits plus 'Merge branch master'."),
12:(B,B,"Two base merges."),
13:(B,B,"Base merge after approval."),
14:(N,N,"'bump version' after approval."),
15:(N,N,"Many new source commits after approval."),
16:(N,N,"New commits after approval."),
17:(N,B,"Extra distinct commit '(#391)' looks like an upstream squash merge arriving through the base merge."),
18:(B,B,"Base commits plus 'Merge branch main'."),
19:(N,N,"Long series of new commits after approval."),
20:(N,N,"New commit after approval."),
21:(N,R,"Dependabot rebase whose first push (branch creation) is not in the archive."),
22:(N,N,"Another pull request merged into this branch ('Merge pull request #209'), bringing changes not in the approval."),
23:(R,R,"Same-message commit re-created on newer base; the approved push is visible."),
24:(N,N,"'Merge pull request #4808' into the branch brings another change."),
25:(N,N,"New 'Updating Visual Diff Goldens' commit plus a merge."),
26:(N,R,"Dependabot rebase with no earlier push visible."),
27:(U,N,"Commit pushed 8 min before approval of the older one; definition gives untraced."),
28:(N,N,"'update readme' after approval."),
29:(R,N,"Fast-forward of a new empty CI commit whose generic message was used before on this reused branch."),
30:(B,B,"Push of 45 commits, list cut to the oldest 20; no new commit visible so base_merge is vacuous; head commit unseen."),
31:(B,B,"Base commits plus 'Merge branch 14.0'."),
32:(U,U,"No push seen between approval and merge."),
33:(B,B,"Push of 37 commits cut to 20, head unseen; base_merge only vacuously."),
34:(U,U,"No push seen at all."),
35:(N,R,"Dependabot rebase; earlier push of the commit not in the archive."),
36:(U,U,"Merged head never appears in any push."),
37:(N,R,"Same title re-pushed with a different full message or author; probably an amend or rebase, unverifiable."),
38:(R,R,"Same message as earlier pushes; merged head itself never appears (missing push)."),
39:(N,N,"'update lock' after approval."),
40:(R,N,"Fast-forward on top of the approved commit with a reused message: a new commit, not a rebase."),
41:(N,R,"Renovate rebase; earlier push not seen."),
42:(U,U,"No push seen."),
43:(N,R,"Repeated dependabot rebases; the first re-push has no visible predecessor."),
44:(U,N,"Commits pushed 3 s before approval of the older head; definition gives untraced."),
45:(U,U,"No push seen."),
46:(U,U,"No push to merged head seen."),
47:(R,R,"Same message as earlier pushes, on a newer base commit."),
48:(B,B,"Base merge."),
49:(B,B,"Base merge."),
50:(B,B,"Base merge."),
51:(N,N,"'Fixing SQL Test' after approval."),
52:(B,B,"Base merge."),
53:(U,U,"No push seen."),
54:(U,U,"No push seen in the interval."),
55:(B,B,"Base merge."),
56:(N,N,"'implement review comments' after approval, then base merge."),
57:(N,N,"New commit disabling an assert after approval."),
58:(R,N,"A run of new commits all titled 'chore: tweaks'; the message rule calls them a rebase."),
59:(N,N,"New source commits and an origin/main merge."),
}
pick = [tuple(p) for p in json.load(open("hand_pick.json"))]
L = [json.loads(l) for l in open("labels.jsonl")]
idx = {p: i for i, p in enumerate(pick)}
for l in L:
    k = (l["window"], l["repo_id"], l["number"])
    l["hand_cause"] = l["hand_substance"] = l["hand_note"] = None
    if k in idx:
        l["hand_cause"], l["hand_substance"], l["hand_note"] = H[idx[k]]
        l["hand_stale"] = True
with open("labels.jsonl", "w") as f:
    for l in L:
        f.write(json.dumps(l) + "\n")
agg = {}
for w in ("2021-03-01_07", "2025-09-08_13"):
    s = [l for l in L if l["window"] == w and l["hand_cause"]]
    agg[w] = dict(n=len(s), pipeline_vs_hand_definition=sum(l["cause"] == l["hand_cause"] for l in s),
                  pipeline_vs_hand_substance=sum(l["cause"] == l["hand_substance"] for l in s),
                  confusion=dict(collections.Counter("%s -> %s" % (l["cause"], l["hand_substance"]) for l in s if l["cause"] != l["hand_substance"])))
    for l in s:
        if l["cause"] != l["hand_cause"]:
            print("DISAGREE", idx[(w, l["repo_id"], l["number"])], l["repo_id"], l["number"], l["cause"], l["hand_cause"])
c = json.load(open("counts.json")); c["hand_agreement"] = agg
json.dump(c, open("counts.json", "w"), indent=1)
print(json.dumps(agg, indent=1))
