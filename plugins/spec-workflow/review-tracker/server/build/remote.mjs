// Git, stored snapshots and the watch on the remote's refs; tools: resume_remote_held_run, resolve_remote_hold.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { create, fire } from "../../machine/machine.mjs";
import { refuse } from "../../machine/guards.mjs";

export function installRemote(C) {
  const { tools, H } = C;
  const abs = (p, what) => {
    if (typeof p !== "string" || !p.trim()) refuse("input.not_a_string", `${what} must be a non-empty string`);
    const e = p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p;
    return path.resolve(e);
  };

  const git = (repo, args, { allowFail = false, env, raw = false } = {}) => {
    if (H.git) return H.git(repo, args, { allowFail, env }); // test seam: the generated-sequence tests run without a repository
    const r = spawnSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env },
      maxBuffer: 64 * 1024 * 1024,
    });
    if (r.status !== 0) {
      if (allowFail) return null;
      refuse("git.failed", `git ${args.join(" ")} failed: ${(r.stderr || r.error?.message || "").trim().slice(0, 400)}`);
    }
    return raw ? r.stdout : r.stdout.trim();
  };

  // P9 detect layer: every remote's fetch URL and distinct push URLs, as sorted ref lists.
  function remoteRefs(repo) {
    const out = {};
    const ls = (url) => {
      const r = spawnSync("git", ["-C", repo, "ls-remote", url], {
        encoding: "utf8",
        timeout: 30000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      });
      return r.status === 0 ? r.stdout.trim().split("\n").filter(Boolean).sort().join("\n") : null;
    };
    for (const remote of (git(repo, ["remote"]) || "").split("\n").filter(Boolean)) {
      const fetchUrl = git(repo, ["remote", "get-url", remote], { allowFail: true }) ?? remote;
      out[remote] = ls(remote);
      const pushUrls = (git(repo, ["remote", "get-url", "--push", "--all", remote], { allowFail: true }) || "").split("\n").filter(Boolean);
      for (const u of new Set(pushUrls)) if (u !== fetchUrl) out[`${remote}#push:${u}`] = ls(u);
    }
    return out;
  }

  // Remote-ref snapshots are kept beside tracker.json, not in it (a 700 KB ls-remote copied into several fields pushed
  // a tracker past the pane's read limit). Each distinct snapshot text is written once, content-addressed:
  // <dir of tracker.json>/remote-refs/<sha256 of the text>.txt. The tracker holds a compact ref per remote,
  // { sha256, refs: <ref count>, file: <path relative to the tracker's dir> }, or null when ls-remote failed
  // (verification_unavailable). Change detection compares sha256; an incident keeps `changes` (the per-ref diff)
  // and the compact before/after. A string where a ref belongs is a snapshot an older server wrote inline: it counts
  // as raw text (hashed for comparison, diffed in place) and migrateSnapshots moves it to a sidecar.
  const SNAP_DIR = "remote-refs";
  const SNAP_SHA = /^[0-9a-f]{64}$/;
  const MAX_STORED_CHANGES = 200; // an incident with no usable baseline diffs against nothing: every ref is a change
  const textSha = (text) => crypto.createHash("sha256").update(text).digest("hex");
  const isSnapRef = (v) => v !== null && typeof v === "object" && typeof v.sha256 === "string" && SNAP_SHA.test(v.sha256);
  const snapFile = (trackerFile, sha) => path.join(path.dirname(trackerFile), SNAP_DIR, `${sha}.txt`);
  // undefined: no such remote; null: ls-remote failed (or an unreadable value); otherwise the sha256 of the snapshot
  const snapSha = (v) => (v === undefined || v === null ? v : typeof v === "string" ? textSha(v) : isSnapRef(v) ? v.sha256 : null);
  const snapRef = (text) => { const sha = textSha(text); return { sha256: sha, refs: text ? text.split("\n").length : 0, file: `${SNAP_DIR}/${sha}.txt` }; };
  // writes the sidecar once (the text, byte for byte: its name is the sha256 of its content); throws when it cannot
  function writeSnapshot(trackerFile, text) {
    const ref = snapRef(text);
    const file = snapFile(trackerFile, ref.sha256);
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, file);
    }
    return ref;
  }
  // Best effort for a fresh snapshot: a sidecar that cannot be written leaves a ref whose diff is later reported as
  // unavailable, not a failed merge record. Detection compares sha256 and never needs the file.
  function storeSnapshot(trackerFile, text) {
    try { return writeSnapshot(trackerFile, text); } catch { return snapRef(text); }
  }
  // a stored value as a compact ref: text is written out, null/undefined stay as they are
  const asSnapRef = (trackerFile, v) => (typeof v === "string" ? storeSnapshot(trackerFile, v) : v);
  const snapRefs = (trackerFile, raw) => Object.fromEntries(Object.entries(raw).map(([remote, text]) => [remote, asSnapRef(trackerFile, text)]));
  // the text behind a stored value; null when it cannot be had (sidecar missing, unreadable or not what its name says)
  function snapText(trackerFile, v) {
    if (typeof v === "string") return v;
    if (!isSnapRef(v)) return null;
    try {
      const text = fs.readFileSync(snapFile(trackerFile, v.sha256), "utf8");
      return textSha(text) === v.sha256 ? text : null;
    } catch {
      return null;
    }
  }
  // Move every inline snapshot of a tracker written by an older server to a sidecar: the creation-time remote_refs,
  // remote_observed, and each incident's before/after/restored_snapshot. Incident ids are not recomputed. A snapshot
  // that cannot be written stays a string (still read correctly); a tracker whose directory is gone is left alone.
  function migrateSnapshots(s) {
    const tf = s.tracker_file;
    if (!tf || !fs.existsSync(path.dirname(tf))) return;
    const one = (o, k) => { if (typeof o?.[k] === "string") o[k] = writeSnapshot(tf, o[k]); }; // a failed write throws: the string stays
    const map = (m) => { if (m && typeof m === "object" && !isSnapRef(m)) for (const k of Object.keys(m)) one(m, k); };
    try {
      map(s.remote_refs);
      for (const r of Object.values(s.repos ?? {})) map(r?.remote_refs);
      for (const m of Object.values(s.remote_observed ?? {})) map(m);
      for (const i of s.remote_incidents ?? []) { one(i, "before"); one(i, "after"); map(i.restored_snapshot); }
    } catch { /* what was moved is valid; the rest is read as before */ }
  }

  const openRemoteHolds = (s) => (s.remote_incidents ?? []).filter((r) => !r.resolution && r.classification !== "external_movement");
  function observeRemoteRefs(s) {
    s.remote_incidents ??= [];
    s.remote_observed ??= {};
    migrateSnapshots(s);
    const tf = s.tracker_file;
    for (const id of C.repoIds(s)) {
      const before = s.remote_observed[id] ?? C.repoOf(s, id).remote_refs ?? {};
      const raw = remoteRefs(C.repoPath(s, id));
      const after = snapRefs(tf, raw); // sidecars are written here, before the caller saves the tracker
      for (const remote of Object.keys({ ...before, ...after })) {
        const was = before[remote], now = after[remote];
        const wasSha = snapSha(was), nowSha = snapSha(now);
        if (wasSha === nowSha && nowSha !== null) continue;
        const unavailable = wasSha === null || nowSha === null;
        // the diff needs both sides' text; a side that cannot be had gives no diff, never a crash
        let changes = null, why = null;
        const oldText = wasSha == null ? "" : snapText(tf, was);
        if (nowSha === null) why = "remote refs unavailable";
        else if (oldText === null) why = `previous snapshot unreadable: ${was?.file ?? wasSha}`;
        else {
          const refs = (v) => new Map(String(v ?? "").split("\n").filter(Boolean).map((line) => { const [sha, ref] = line.split(/\s+/); return [ref, sha]; }));
          const old = refs(oldText), next = refs(raw[remote]);
          changes = [...new Set([...old.keys(), ...next.keys()])].filter((ref) => old.get(ref) !== next.get(ref)).map((ref) => ({ ref, before: old.get(ref) ?? null, after: next.get(ref) ?? null }));
        }
        let evidence = { run_ref_match: nowSha === null ? false : null, matched_run_commits: [] }; // null: no diff to match
        let unrelated = false; // a per-ref diff that no ref, run commit or local commit ties to this run
        if (changes) {
          const runHeads = [C.repoOf(s, id).integration_branch, ...s.lanes.filter((l) => C.laneRepo(s, l) === id).map((l) => l.branch)];
          const runCommits = new Set(runHeads.flatMap((branch) => (git(C.repoPath(s, id), ["rev-list", `${C.repoOf(s, id).base_sha}..${branch}`], { allowFail: true }) ?? "").split("\n").filter(Boolean)));
          // A change holds only when it touches this run: the run's ref namespace, a commit of the run (old or new side),
          // or a new commit already in this clone that is not part of the base (made here on no run branch). The remote
          // check lists refs and fetches nothing, so a teammate's push from another clone is not in this repository.
          const repo = C.repoPath(s, id), baseSha = C.repoOf(s, id).base_sha;
          const madeHere = (sha) => !!sha && git(repo, ["cat-file", "-e", `${sha}^{commit}`], { allowFail: true }) !== null && git(repo, ["merge-base", "--is-ancestor", sha, baseSha], { allowFail: true }) === null;
          const ofRun = (c) => c.ref.includes(`spec-ralph/${s.slug}-${s.run8}`) || runCommits.has(c.after) || runCommits.has(c.before);
          evidence = { run_ref_match: changes.some(ofRun), matched_run_commits: changes.filter((c) => runCommits.has(c.after)).map((c) => c.after) };
          unrelated = !changes.some((c) => ofRun(c) || madeHere(c.after));
        }
        // Absence from run branches cannot prove external authorship: a writer may publish another branch.
        // A change that touches nothing of this run is recorded without a hold; no diff, or an unreadable remote, still holds.
        const classification = unavailable ? "verification_unavailable" : unrelated ? "external_movement" : "possible_publication";
        const key = crypto.createHash("sha256").update(JSON.stringify([id, remote, wasSha ?? null, nowSha ?? null])).digest("hex");
        // The same snapshot pair can recur (a ref published, deleted, published again). An earlier external_movement record
        // must not hide a hold that now applies (the commit has since become local), so it is replaced by the hold.
        const prior = s.remote_incidents.findIndex((r) => r.id === key);
        const supersede = prior >= 0 && s.remote_incidents[prior].classification === "external_movement" && !s.remote_incidents[prior].resolution && classification !== "external_movement";
        if (supersede) s.remote_incidents.splice(prior, 1);
        if (prior < 0 || supersede) {
          const capped = changes && changes.length > MAX_STORED_CHANGES;
          create("remote_incident", classification === "external_movement" ? "observed_elsewhere" : "observed", { refs: { was: wasSha ?? null, now: nowSha ?? null } });
          s.remote_incidents.push({
            id: key, repo: id, remote, before: asSnapRef(tf, was) ?? null, after: now ?? null,
            changes: capped ? changes.slice(0, MAX_STORED_CHANGES) : changes,
            ...(capped ? { changes_total: changes.length } : {}),
            ...(changes ? {} : { changes_unavailable: why }),
            classification, observed_at: H.nowIso(), evidence,
          });
        }
      }
      s.remote_observed[id] = after;
    }
  }

  tools.resume_remote_held_run = {
    description: "Recover a legacy build closed solely because remote refs moved. Preserves tasks, branches, checks, closure history and linked gate. Refuses conflicting open builds. Requires explicit attribution evidence.",
    schema: { type: "object", required: ["run_id", "evidence"], properties: { run_id: { type: "string" }, evidence: { type: "string" } } },
    run(params) {
      const s = C.loadImpl(params.run_id);
      H.requireString(params.evidence, "external-movement evidence");
      const legacy = (s.remote_incidents ?? []).filter((r) => r.legacy_abort_reason && !r.resolution);
      if (s.status !== "closed" || s.outcome !== "aborted" || !legacy.length) refuse("resume_remote_held_run.not_a_remote_abort", "only a legacy remote-ref abort can be resumed here");
      const paths = new Set(C.repoIds(s).map((id) => C.repoPath(s, id)));
      const conflicting = [];
      for (const [id, entry] of Object.entries(H.loadIndex())) if (id !== s.run_id && entry.kind === "implement" && entry.status === "open") {
        const other = C.loadImpl(id);
        if (C.repoIds(other).some((r) => paths.has(C.repoPath(other, r)))) conflicting.push(id);
      }
      if (conflicting.length) refuse("resume_remote_held_run.repo_held", `open build ${conflicting[0]} holds this repository; resolve it before resuming`);
      let gate = null;
      if (s.gate_run_id) {
        gate = H.loadRun(s.gate_run_id);
        if (gate.status === "closed" && !String(gate.close_reason ?? "").startsWith(`implementation run ${s.run_id} closed:`)) refuse("resume_remote_held_run.gate_closed_on_its_own", "linked gate closed independently; review recovery before resuming");
      }
      (s.closure_history ??= []).push({ outcome: s.outcome, closed_at: s.closed_at, reason: s.close_reason, recovery_evidence: params.evidence });
      for (const incident of legacy) fire("remote_incident", incident, "resolved", { attribution: params.evidence, kind: "external_movement", write() { incident.resolution = { kind: "external_movement", evidence: params.evidence, at: H.nowIso() }; } });
      fire("run", s, "recovered", { incidents: legacy, attribution: params.evidence, conflicting }); s.outcome = null; delete s.closed_at; delete s.close_reason;
      if (gate?.status === "closed") {
        (gate.closure_history ??= []).push({ closed_at: gate.closed_at, reason: gate.close_reason });
        fire("gate_run", gate, "reopened", { incidents: legacy }); delete gate.closed_at; delete gate.close_reason; H.saveRun(gate);
      }
      H.pushEvent(s, "legacy remote-ref abort recovered with attribution evidence"); H.saveRun(s); C.syncWorkspace(s);
      return { run_id: s.run_id, recovered: true, next: C.nextHints(s) };
    },
  };

  tools.resolve_remote_hold = {
    description: "Resolve attributable publication evidence and continue the same build. external_movement, verification_restored or acknowledged_publication retains the incident and evidence; never rewrites it as a clean remote check.",
    schema: { type: "object", required: ["run_id", "incident_id", "resolution", "evidence"], properties: { run_id: { type: "string" }, incident_id: { type: "string" }, resolution: { type: "string", enum: ["external_movement", "verification_restored", "acknowledged_publication"] }, evidence: { type: "string" } } },
    run(params) {
      const s = C.loadImpl(params.run_id); H.requireOpen(s);
      H.requireString(params.evidence, "attribution evidence");
      const incident = s.remote_incidents?.find((r) => r.id === params.incident_id);
      if (!incident) refuse("resolve_remote_hold.unknown_incident", "unknown incident_id");
      if (!["external_movement", "verification_restored", "acknowledged_publication"].includes(params.resolution)) refuse("resolve_remote_hold.unknown_resolution", "invalid remote resolution");
      if (params.resolution === "verification_restored") {
        migrateSnapshots(s);
        const raw = remoteRefs(C.repoPath(s, incident.repo));
        if (raw[incident.remote] == null || Object.values(raw).some((r) => r === null)) refuse("resolve_remote_hold.remote_unreadable", "remote verification still unavailable");
        // compared by sha256: the incident's before is a compact ref (or, from an older server, the text itself)
        if (incident.before != null && snapSha(raw[incident.remote]) !== snapSha(incident.before)) refuse("resolve_remote_hold.refs_differ", "remote refs differ from pre-outage evidence; resolve external_movement or acknowledged_publication with evidence");
        const snapshot = snapRefs(s.tracker_file, raw);
        s.remote_observed ??= {}; s.remote_observed[incident.repo] = snapshot;
        incident.restored_snapshot = snapshot;
      }
      if (incident.resolution && (incident.resolution.kind !== params.resolution || incident.resolution.evidence !== params.evidence)) refuse("resolve_remote_hold.already_resolved", "incident resolution is immutable");
      if (!incident.resolution) fire("remote_incident", incident, "resolved", { attribution: params.evidence, kind: params.resolution, restored: incident.restored_snapshot, write() { incident.resolution = { kind: params.resolution, evidence: params.evidence, at: H.nowIso(), retained_risk: params.resolution === "acknowledged_publication" }; } });
      H.pushEvent(s, `remote incident ${incident.id} resolved ${params.resolution}`); H.saveRun(s);
      return { incident, next: C.nextHints(s) };
    },
  };

  Object.assign(C, {
    abs, git, remoteRefs, snapRefs, migrateSnapshots, openRemoteHolds, observeRemoteRefs,
  });
}
