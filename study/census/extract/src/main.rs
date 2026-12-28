//! Streams GH Archive hour files and keeps only what the stale-approval census needs.
//!
//!   census-extract hours <outdir> <jobs> <YYYY-MM>   download and reduce every hour of one month
//!   census-extract pushes <outdir> <YYYY-MM>         keep pushes to branches that had a review, drop the rest
//!   census-extract file <in.json.gz> <outprefix>     reduce one local file (planted tests)
//!
//! CENSUS_SOURCE picks another archive with the same file names (the OpenDigger mirror: https://gharchive.open-digger.net).
//! Output is TSV under zstd. `r` files hold reviews, review comments and pull request events; `p` files hold pushes.
//! A download that fails is written to <month>.missing with its reason. It is never counted as an empty hour.
use flate2::read::MultiGzDecoder;
use memchr::memmem;
use serde::Deserialize;
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

type S = Option<String>;
#[derive(Deserialize, Default)] struct User { #[serde(default)] login: S, #[serde(default, rename = "type")] kind: S }
#[derive(Deserialize, Default)] struct Repo { #[serde(default)] id: Option<u64>, #[serde(default)] name: S, #[serde(default)] language: S, #[serde(default)] stargazers_count: Option<u64>, #[serde(default)] fork: Option<bool> }
#[derive(Deserialize)] struct Head<T> { #[serde(rename = "type")] kind: String, id: String, created_at: String, actor: User, repo: Repo, payload: T }
#[derive(Deserialize, Default)] struct Side { #[serde(default, rename = "ref")] r: S, #[serde(default)] sha: S, #[serde(default)] repo: Option<Repo> }
#[derive(Deserialize, Default)] struct Pr {
  #[serde(default)] id: Option<u64>, #[serde(default)] number: Option<u64>, #[serde(default)] merged: Option<bool>,
  #[serde(default)] merged_at: S, #[serde(default)] created_at: S, #[serde(default)] merge_commit_sha: S,
  #[serde(default)] head: Side, #[serde(default)] base: Side, #[serde(default)] user: Option<User>, #[serde(default)] merged_by: Option<User>,
  #[serde(default)] auto_merge: Option<serde::de::IgnoredAny>, #[serde(default)] commits: Option<u64>, #[serde(default)] additions: Option<u64>,
  #[serde(default)] deletions: Option<u64>, #[serde(default)] changed_files: Option<u64>, #[serde(default)] author_association: S, #[serde(default)] body: S,
}
#[derive(Deserialize, Default)] struct Review { #[serde(default)] id: Option<u64>, #[serde(default)] state: S, #[serde(default)] commit_id: S, #[serde(default)] user: Option<User>, #[serde(default)] submitted_at: S, #[serde(default)] author_association: S }
#[derive(Deserialize, Default)] struct Comment { #[serde(default)] pull_request_review_id: Option<u64>, #[serde(default)] created_at: S }
#[derive(Deserialize, Default)] struct PrPayload { #[serde(default)] action: S, #[serde(default)] number: Option<u64>, #[serde(default)] pull_request: Option<Pr>, #[serde(default)] review: Option<Review>, #[serde(default)] comment: Option<Comment> }
#[derive(Deserialize, Default)] struct Author { #[serde(default)] name: S }
#[derive(Deserialize, Default)] struct Commit { #[serde(default)] message: S, #[serde(default)] distinct: Option<bool>, #[serde(default)] author: Option<Author> }
#[derive(Deserialize, Default)] struct PushPayload { #[serde(default, rename = "ref")] r: S, #[serde(default)] head: S, #[serde(default)] before: S, #[serde(default)] size: Option<i64>, #[serde(default)] distinct_size: Option<i64>, #[serde(default)] commits: Option<Vec<Commit>> }

fn clean(s: &S) -> String { s.as_deref().unwrap_or("").chars().map(|c| if c == '\t' || c == '\n' || c == '\r' { ' ' } else { c }).collect() }
fn n(v: Option<u64>) -> String { v.map(|x| x.to_string()).unwrap_or_default() }
fn fnv(parts: &[&str]) -> u64 { let mut h = 0xcbf29ce484222325u64; for p in parts { for b in p.bytes().chain([0]) { h ^= b as u64; h = h.wrapping_mul(0x100000001b3); } } h }

/// Text markers coding agents leave in a pull request body. Only the marker name is kept, never the body.
fn marker(body: &S) -> &'static str {
  let b = match body { Some(b) => b, None => return "" };
  for (needle, name) in [("Generated with [Claude Code]", "claude"), ("chatgpt.com/codex", "codex"), ("cursor.com/background-agent", "cursor"), ("cursor.com/agents", "cursor"),
    ("app.devin.ai", "devin"), ("jules.google.com", "jules"), ("Copilot coding agent", "copilot"), ("ampcode.com", "amp"), ("opencode.ai", "opencode")] {
    if b.contains(needle) { return name; }
  }
  ""
}

fn reduce(input: impl Read, r: &mut impl Write, p: &mut impl Write) -> Result<[u64; 4], String> {
  let mut rd = BufReader::with_capacity(1 << 20, MultiGzDecoder::new(input));
  let (pr_f, push_f) = (memmem::Finder::new("\"type\":\"PullRequest"), memmem::Finder::new("\"type\":\"PushEvent\""));
  let mut line = Vec::with_capacity(1 << 16);
  let mut c = [0u64; 4]; // lines, pull request events kept, pushes kept, parse failures
  loop {
    line.clear();
    if rd.read_until(b'\n', &mut line).map_err(|e| e.to_string())? == 0 { break; }
    c[0] += 1;
    // The event's own type is near the start of the line in every year seen.
    let top = &line[..line.len().min(200)];
    if push_f.find(top).is_some() {
      let e: Head<PushPayload> = match serde_json::from_slice(&line) { Ok(e) => e, Err(_) => { c[3] += 1; continue } };
      if e.kind != "PushEvent" { continue; }
      let (mut distinct, mut base_merges, mut into) = (0, 0, String::new());
      let mut ids = vec![];
      for k in e.payload.commits.iter().flatten().filter(|k| k.distinct != Some(false)) {
        distinct += 1;
        let m = k.message.as_deref().unwrap_or("");
        let first = m.lines().next().unwrap_or("");
        if first.starts_with("Merge branch '") || first.starts_with("Merge remote-tracking branch '") || first.starts_with("Merge upstream") {
          base_merges += 1; into = first.split('\'').nth(1).unwrap_or("").to_string();
        } else { ids.push(format!("{:08x}", fnv(&[k.author.as_ref().and_then(|a| a.name.as_deref()).unwrap_or(""), m]) as u32)); }
      }
      let listed = e.payload.commits.as_ref().map(|v| v.len().to_string()).unwrap_or_default();
      writeln!(p, "{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}", e.created_at, n(e.repo.id), clean(&e.payload.r), clean(&e.payload.before), clean(&e.payload.head),
        e.payload.size.map(|x| x.to_string()).unwrap_or_default(), e.payload.distinct_size.map(|x| x.to_string()).unwrap_or_default(), listed, distinct, base_merges, clean(&Some(into)), ids.join(","), clean(&e.actor.login)).map_err(|e| e.to_string())?;
      c[2] += 1;
    } else if pr_f.find(top).is_some() {
      let e: Head<PrPayload> = match serde_json::from_slice(&line) { Ok(e) => e, Err(_) => { c[3] += 1; continue } };
      let act = e.payload.action.as_deref().unwrap_or("");
      let k = match e.kind.as_str() {
        "PullRequestReviewEvent" => "R",
        "PullRequestReviewCommentEvent" => "C",
        "PullRequestEvent" if ["opened", "closed", "merged", "reopened"].contains(&act) => "E",
        _ => continue,
      };
      let d = Pr::default(); let pr = e.payload.pull_request.as_ref().unwrap_or(&d);
      let u = User::default(); let author = pr.user.as_ref().unwrap_or(&u);
      let num = n(pr.number.or(e.payload.number));
      write!(r, "{k}\t{}\t{}\t{}\t{}\t{num}\t{}\t{act}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}", e.id, e.created_at, n(e.repo.id), clean(&e.repo.name), n(pr.id), clean(&e.actor.login),
        clean(&pr.head.sha), clean(&pr.head.r), n(pr.head.repo.as_ref().and_then(|x| x.id)), clean(&pr.base.r), clean(&pr.base.sha), clean(&author.login), clean(&author.kind), clean(&pr.created_at)).map_err(|e| e.to_string())?;
      match k {
        "R" => { let q = e.payload.review.unwrap_or_default(); let ru = q.user.unwrap_or_default();
          writeln!(r, "\t{}\t{}\t{}\t{}\t{}\t{}\t{}", n(q.id), clean(&q.state).to_lowercase(), clean(&q.commit_id), clean(&ru.login), clean(&ru.kind), clean(&q.submitted_at), clean(&q.author_association)) }
        "C" => { let q = e.payload.comment.unwrap_or_default(); writeln!(r, "\t{}\t{}\t\t\t\t\t", n(q.pull_request_review_id), clean(&q.created_at)) }
        _ => { let br = pr.base.repo.as_ref(); let m = pr.merged_by.as_ref();
          writeln!(r, "\t{}\t{}\t{}\t{}\t{}\t{}\t{}", pr.merged.map(|b| (b as u8).to_string()).unwrap_or_default(), clean(&pr.merged_at), clean(&pr.merge_commit_sha), clean(&m.and_then(|m| m.login.clone())), marker(&pr.body),
            [n(pr.commits), n(pr.additions), n(pr.deletions), n(pr.changed_files), (pr.auto_merge.is_some() as u8).to_string()].join("|"),
            [n(br.and_then(|b| b.stargazers_count)), clean(&br.and_then(|b| b.language.clone())), br.and_then(|b| b.fork).map(|b| (b as u8).to_string()).unwrap_or_default(), clean(&pr.author_association)].join("|")) }
      }.map_err(|e| e.to_string())?;
      c[1] += 1;
    }
  }
  Ok(c)
}

fn enc(path: &str) -> zstd::stream::AutoFinishEncoder<'static, BufWriter<File>> { zstd::Encoder::new(BufWriter::new(File::create(path).unwrap()), 3).unwrap().auto_finish() }

fn hour(dir: &str, h: &str) -> Result<[u64; 4], String> {
  let (rp, pp, ok) = (format!("{dir}/{h}.r.zst"), format!("{dir}/{h}.p.zst"), format!("{dir}/{h}.ok"));
  if let Ok(s) = fs::read_to_string(&ok) { let v: Vec<u64> = s.split_whitespace().filter_map(|x| x.parse().ok()).collect(); if v.len() == 4 { return Ok([v[0], v[1], v[2], v[3]]); } }
  let mut last = String::new();
  for attempt in 0..4 {
    if attempt > 0 { std::thread::sleep(std::time::Duration::from_secs(2 << attempt)); }
    let mut ch = Command::new("curl").args(["-sSf", "-m", "1200", &format!("{}/{h}.json.gz", std::env::var("CENSUS_SOURCE").unwrap_or("https://data.gharchive.org".into()))]).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    let out = ch.stdout.take().unwrap();
    let res = { let (mut r, mut p) = (enc(&rp), enc(&pp)); reduce(out, &mut r, &mut p) };
    let mut err = String::new(); ch.stderr.take().unwrap().read_to_string(&mut err).ok();
    let st = ch.wait().map_err(|e| e.to_string())?;
    match (st.success(), res) {
      (true, Ok(c)) if c[0] > 0 => { fs::write(&ok, format!("{} {} {} {}", c[0], c[1], c[2], c[3])).unwrap(); return Ok(c); }
      (s, r) => { last = format!("curl_ok={s} reduce={:?} {}", r.map(|c| c[0]), err.trim()); if err.contains("404") { break; } }
    }
  }
  fs::remove_file(&rp).ok(); fs::remove_file(&pp).ok();
  Err(last)
}

fn hours_of(month: &str) -> Vec<String> {
  let (y, m) = month.split_once('-').unwrap(); let (y, m): (u32, u32) = (y.parse().unwrap(), m.parse().unwrap());
  let days = match m { 2 => if y % 4 == 0 { 29 } else { 28 }, 4 | 6 | 9 | 11 => 30, _ => 31 };
  (1..=days).flat_map(|d| (0..24).map(move |h| format!("{y}-{m:02}-{d:02}-{h}"))).collect()
}

fn lines(path: &str) -> impl Iterator<Item = String> { BufReader::with_capacity(1 << 18, zstd::Decoder::new(File::open(path).unwrap()).unwrap()).lines().map(|l| l.unwrap()) }

fn main() {
  let a: Vec<String> = std::env::args().collect();
  match a[1].as_str() {
    "file" => { let c = { let (mut r, mut p) = (enc(&format!("{}.r.zst", a[3])), enc(&format!("{}.p.zst", a[3]))); reduce(File::open(&a[2]).unwrap(), &mut r, &mut p).unwrap() }; println!("{c:?}"); }
    "hours" => {
      let (dir, jobs, month) = (format!("{}/{}", a[2], a[4]), a[3].parse::<usize>().unwrap(), &a[4]);
      fs::create_dir_all(&dir).unwrap();
      let hs = hours_of(month); let next = AtomicUsize::new(0); let tot = Mutex::new([0u64; 4]); let bad = Mutex::new(vec![]);
      std::thread::scope(|s| for _ in 0..jobs { s.spawn(|| loop {
        let i = next.fetch_add(1, Ordering::Relaxed); if i >= hs.len() { break; }
        match hour(&dir, &hs[i]) { Ok(c) => { let mut t = tot.lock().unwrap(); for j in 0..4 { t[j] += c[j]; } } Err(e) => bad.lock().unwrap().push(format!("{}\t{}", hs[i], e)) }
      }); });
      let mut bad = bad.into_inner().unwrap(); bad.sort();
      fs::write(format!("{}/{}.missing", a[2], month), bad.join("\n")).unwrap();
      let t = tot.into_inner().unwrap();
      println!("{month} hours={} missing={} lines={} pr={} push={} unparsed={}", hs.len(), bad.len(), t[0], t[1], t[2], t[3]);
    }
    "pushes" => {
      let dir = format!("{}/{}", a[2], a[3]); let mut keep: HashSet<u64> = HashSet::new();
      let mut files: Vec<String> = hours_of(&a[3]).into_iter().map(|h| format!("{dir}/{h}")).filter(|f| fs::metadata(format!("{f}.r.zst")).is_ok()).collect();
      { let mut out = enc(&format!("{}/{}.r.zst", a[2], a[3]));
        for f in &files { for l in lines(&format!("{f}.r.zst")) { let c: Vec<&str> = l.split('\t').collect(); if c[0] == "R" { keep.insert(fnv(&[c[11], c[10]])); } writeln!(out, "{l}").unwrap(); } } }
      let mut kept = 0u64;
      { let mut out = enc(&format!("{}/{}.p.zst", a[2], a[3]));
        for f in files.drain(..) { for l in lines(&format!("{f}.p.zst")) { let mut c = l.split('\t'); c.next(); let repo = c.next().unwrap(); let r = c.next().unwrap(); if keep.contains(&fnv(&[repo, r.strip_prefix("refs/heads/").unwrap_or(r)])) { kept += 1; writeln!(out, "{l}").unwrap(); } } } }
      println!("{} reviewed_branches={} pushes_kept={kept}", a[3], keep.len());
      fs::remove_dir_all(&dir).unwrap();
    }
    _ => panic!("usage: hours|pushes|file"),
  }
}
