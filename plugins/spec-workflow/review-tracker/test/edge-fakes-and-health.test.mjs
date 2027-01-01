import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PLUGIN_ROOT, REPO_ROOT, initGitRepo, setupTestEnv } from "./helpers/env.mjs";
import { collect, renderEvidence } from "../bin/cycle-health.mjs";
import { TEST_DISCIPLINE, cheatList, reviewSkeleton } from "../server/prompts.mjs";
import { testRules } from "../server/test-lifecycle.mjs";

let env;
after(() => env?.cleanup());
env = setupTestEnv("rt-edge-fakes-");

const lineWith = (text, ...parts) => text.split("\n").find((line) => parts.every((part) => (part instanceof RegExp ? part.test(line) : line.includes(part))));

test("P-4.1: prompts and planning docs ask for injected edges and tell an edge fake from a mock of the unit under test, and cheatList is unchanged", () => {
  const edges = ["`fs`", "`net`", "`clock`", /edge|boundary/, /injected/, /in-memory fakes?/, /unit under test/];
  const skill = fs.readFileSync(path.join(PLUGIN_ROOT, "skills/spec-ralplan/SKILL.md"), "utf8");
  const format = fs.readFileSync(path.join(REPO_ROOT, "docs/plan-format.md"), "utf8");
  for (const [name, text] of Object.entries({ TEST_DISCIPLINE: TEST_DISCIPLINE.join("\n"), testRules: testRules([]).join("\n"), skill, format })) {
    assert.ok(lineWith(text, ...edges), `${name} does not keep edges injected and apart from the unit under test`);
  }
  for (const [name, text] of Object.entries({ skill, format })) {
    assert.ok(lineWith(text, "Effects:", "`none`", "`fs, net, clock, env, process, db, deps`"), `${name} does not list the effects`);
    assert.ok(lineWith(text, "## Reference oracles", "`Effects: none`", /pure/), `${name} does not keep oracle steps pure`);
  }
  assert.ok(lineWith(format, /every lockfile edit/i, "`deps`", /version bump/), "the plan format does not count every lockfile edit as deps");

  for (const [stage, role] of [["gate", "verify"], ["gate", "discover"], ["pr", "verify"]]) {
    const prompt = reviewSkeleton({ stage, role, lane: "codex-verify" });
    assert.ok(lineWith(prompt, "`Clock`", "`Fs`", "`HttpClient`", /fake/, /valid and encouraged/, /not a finding/, /integration check/), `${stage} ${role}: an edge fake is no finding`);
    assert.ok(lineWith(prompt, /^- .*mock or stub of the unit under test/), `${stage} ${role}: a mock of the unit under test is a finding`);
  }

  const list = cheatList({
    repos: [{ dir: "/repo", base: "a".repeat(40), head: "b".repeat(40), testPaths: ["checks/**"], approvedFiles: ["plan.md"] }],
    planPath: "/repo/plan.md", planSha256: "c".repeat(64), logs: ["/logs/check.log"], twinLogs: ["/logs/P-1.1/control.log"],
  });
  assert.equal(list.split("\n").filter((line) => line.startsWith("- ")).length, 9);
  assert.equal(createHash("sha256").update(list).digest("hex"), "aa5b6a7bdc46b969b177f1b6b7a61be2c2ec55cd46967552472f276f245e48cc", "the list as it was before edge fakes had a rule");
});

let repos = 0;
function hazardsBetween(before, now) {
  const dir = path.join(env.root, `repo-${++repos}`);
  const repo = initGitRepo(dir, { "src/app.mjs": "export const ok = true;\n", ...before });
  const base = repo.head();
  for (const [file, text] of Object.entries(now)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  repo.git("add", "-A");
  repo.git("commit", "-qm", "wave 1");
  const evidence = collect({
    run_id: "i-1", layout: 2, repo: dir, base_sha: base, integration_head: repo.head(), plan_path: "plan.md", test_paths: [], acs: [], merge_checks: [], tasks: [], lanes: [],
    waves: [{ n: 1, base_sha: base, merge: { result_path: path.join(dir, "none.json") } }],
  }, { processes: [] });
  const flags = renderEvidence(evidence).split("## Measured flags\n")[1].split("\n\n")[0].split("\n");
  return { hazards: evidence.test_hazards.map(({ file, line, detail }) => `${file}:${line} ${detail}`), bullets: flags.filter((flag) => flag.includes("wall-clock")) };
}
const filesPerSetup = (name, setups, detailOf = () => undefined) => Object.fromEntries(Object.entries(setups).flatMap(([file, calls]) =>
  Object.entries(calls).flatMap(([call, lines]) => lines.map((line, i) => [
    file.replace("#", `${name}_${call.replace(/\W/g, "_")}${i}`), [[line], [`${call}"https://api.service.org/v1")`, detailOf(call)]],
  ]))));
const bulletOf = (hazard) => {
  const [, place, detail] = /^(\S+) (.*)$/.exec(hazard);
  return `- ${place} adds a real wall-clock sleep or live network call in a test (${detail}); inject a fake clock or transport at the edge`;
};

test("P-4.2: the evidence flags each added test line that really sleeps 50 ms or more or calls a live host, and no other line", () => {
  const files = {
    "test/wait.test.mjs": [
      ["await new Promise((r) => setTimeout(r, 50));", "setTimeout 50 ms"],
      ["await new Promise((r) => setTimeout(r, 49));"],
      ["setTimeout(() => {", "setTimeout 1000 ms"], ["  done(1, [2, 3]);"], ["}, 1_000);"],
      ["setTimeout(r,50);", "setTimeout 50 ms"],
      ["setTimeout(() => log(\")\"), 50);", "setTimeout 50 ms"],
      ["clock.setTimeout(r, 500);"],
      ["// setTimeout(r, 50);"],
      ["/* fetch(\"https://api.service.org/v1\")"], ["setTimeout(r, 50); */"],
      ["const text = \"setTimeout(r, 50)\", quote = /[\"'`]/;"],
      ["await fetch(\"https://api.service.org/v1?token=s3cret\");", "fetch to api.service.org"],
      ["await axios.get(", "axios.get to api.service.org"], ["  `https://api.service.org/${id}`);"],
      ["https.get(\"https://user@api.service.org:8443/v1\", done);", "https.get to api.service.org"],
      ["await fetch(\"http://127.0.0.1:8080/v1\", { headers: { origin: \"https://api.service.org\" } });"],
      ["await fetch(`http://localhost:${port}/v1`);"],
      ["await fetch(\"http://[::1]:8080/v1\");"],
      ["await fetch(\"https://api.invalid/v1\");"],
      ["await fetch(\"https://shop.example/v1\");"],
      ["await fetch(`https://${host}/v1`);"],
      ["await fetch(/* \"https://api.service.org/v1\" */ localUrl);"],
      ["await client.fetch(\"https://api.service.org/v1\");"],
    ],
    "tests/test_wait.py": [
      ["time.sleep(0.05)", "time.sleep 50 ms"], ["time.sleep(0.0512346)", "time.sleep 51.235 ms"], ["time.sleep(0.049)"], ["await asyncio.sleep(1)", "asyncio.sleep 1000 ms"], ["# time.sleep(1)"], ["clock.sleep(1)"],
      ["requests.get(\"https://api.service.org/v1\")", "requests.get to api.service.org"],
      ["requests.request(\"GET\", \"https://api.service.org/v1\")", "requests.request to api.service.org"],
      ["requests.request(**local)[\"https://api.service.org/v1\"]"],
      ["httpx.post(\"https://api.service.org/v1\")", "httpx.post to api.service.org"],
      ["urllib.request.urlopen(\"https://api.service.org/v1\")", "urllib.request.urlopen to api.service.org"],
    ],
    "tests/WaitTest.php": [["<?php"], ["usleep(50000);", "usleep 50 ms"], ["usleep(49000);"], ["sleep(1);", "sleep 1000 ms"], ["sleep(0.049);"], ["$clock->sleep(1);"], ["# sleep(1);"]],
    "test/wait_test.rb": [["sleep 0.05", "sleep 50 ms"], ["sleep(0.049)"], ["# sleep 1"]],
    "test/wait.sh": [["sleep 1", "sleep 1000 ms"], ["sleep 0.04"], ["# sleep 1"]],
    "tests/wait.rs": [
      ["fn borrowed<'a>(name: &'a str) { thread::sleep(Duration::from_millis(50)); }", "thread::sleep 50 ms"], ["thread::sleep(Duration::from_millis(49));"],
      ["std::thread::sleep(std::time::Duration::from_secs(1));", "thread::sleep 1000 ms"],
      ["thread::sleep(Duration::from_micros(50_000));", "thread::sleep 50 ms"], ["thread::sleep(Duration::from_micros(49_000));"], ["// thread::sleep(Duration::from_secs(1));"],
    ],
    "wait_test.go": [
      ["time.Sleep(50 * time.Millisecond)", "time.Sleep 50 ms"], ["time.Sleep(49 * time.Millisecond)"], ["time.Sleep(time.Second)", "time.Sleep 1000 ms"],
      ["time.Sleep(50000 * time.Microsecond)", "time.Sleep 50 ms"], ["time.Sleep(49000 * time.Microsecond)"], ["time.Sleep(time.Millisecond)"], ["// time.Sleep(time.Second)"],
      ["http.Get(\"https://api.service.org/v1\")", "http.Get to api.service.org"],
    ],
    "test/stubbed.test.mjs": [["mock.method(globalThis, \"fetch\", fake);"], ["await fetch(\"https://api.service.org/v1\");"], ["await axios.get(\"https://api.service.org/v1\");", "axios.get to api.service.org"]],
    "test/replaced.test.mjs": [["globalThis.fetch = async () => reply;"], ["await fetch(\"https://api.service.org/v1\");"]],
    "test/intercepted.test.mjs": [["import nock from \"nock\";"], ["await fetch(\"https://api.service.org/v1\");", "fetch to api.service.org"]],
    "src/wait.mjs": [["setTimeout(r, 50);"]],
    ...filesPerSetup("mocked", {
      "test/#.test.mjs": {
        "fetch(": [
          "import nock from 'nock'; nock('https://api.service.org').get('/v1').reply(200);",
          "import { setupServer } from 'msw/node'; const server = setupServer(...handlers); server.listen();",
          "server.use(http.get('https://api.service.org/v1', reply));",
          "const agent = new MockAgent(); setGlobalDispatcher(agent); agent.get(origin).intercept({ path }).reply(200);",
          "const fetch = async () => reply;", "function fetch() { return reply; }",
          "vi.stubGlobal('fetch', fake);", "fetchMock.mockGlobal();", "vi.mocked(fetch).mockResolvedValue(reply);", "jest.mock('node-fetch');",
          "vi.spyOn(globalThis as any, 'fetch').mockResolvedValue(reply);",
          "const spy = vi.spyOn(globalThis, 'fetch'); spy.mockImplementation(fake);",
          "sinon.stub(globalThis, 'fetch').resolves(reply);", "spyOn(window, 'fetch').and.returnValue(reply);",
        ],
        "axios.get(": ["new MockAdapter(axios).onGet().reply(200);", "vi.mock('axios');", "axios.get = fake;", "axios.get.mockResolvedValue(reply);", "sinon.stub(axios);"],
        "https.get(": ["mock.method(https, 'get', fake);", "jest.mock('node:https');"],
      },
      "tests/test_#.py": {
        "requests.get(": [
          "@responses.activate", "requests_mock.get(url, text='ok')", "httpretty.enable()", "@pytest.mark.vcr", "@patch('app.client.requests.get')",
          "mocker.patch.object(requests, 'get')", "monkeypatch.setattr(requests.Session, 'request', fake)", "@patch('requests.Session.request')",
        ],
        "httpx.get(": ["httpx_mock.add_response(text='ok')", "@respx.mock", "client = httpx.Client(transport=httpx.MockTransport(reply))"],
        "urllib.request.urlopen(": ["@patch('urllib.request.urlopen')"],
      },
      "#_test.go": { "http.Get(": ["httpmock.Activate()", "gock.New(url).Reply(200)", "http.DefaultTransport = fake"] },
    }),
    ...filesPerSetup("unmocked", {
      "test/#.test.mjs": {
        "fetch(": [
          "const library = 'nock';", "const example = \"nock(url).get('/v1').reply(200)\";", "// nock(url).get('/v1').reply(200);",
          "import { http } from 'msw'; import { setupServer } from 'msw/node';", "import { MockAgent, setGlobalDispatcher } from 'undici';",
          "import MockAdapter from 'axios-mock-adapter'; new MockAdapter(axios);", "import fetchMock from 'fetch-mock';", "const fetch = require('node-fetch');",
          "vi.spyOn(globalThis, 'fetch');", "mock.method(globalThis, 'fetch');", "mock.method(client, 'fetch', fake);", "if (globalThis.fetch === real) skip();",
        ],
        "axios.get(": ["import MockAdapter from 'axios-mock-adapter';", "vi.mock('./axios-client');", "mock.method(axios, 'post', fake);"],
      },
      "tests/test_#.py": {
        "requests.get(": ["import requests_mock", "from responses import RequestsMock", "import vcr, httpretty", "@patch('app.client.requests')"],
        "httpx.get(": ["import respx", "from httpx import MockTransport"],
      },
      "#_test.go": { "http.Get(": ["import \"github.com/jarcoal/httpmock\""] },
    }, (call) => `${call.slice(0, -1)} to api.service.org`),
  };
  const expected = Object.entries(files).flatMap(([file, lines]) => lines.flatMap(([, detail], i) => (detail ? [`${file}:${i + 1} ${detail}`] : [])));
  const all = hazardsBetween({}, Object.fromEntries(Object.entries(files).map(([file, lines]) => [file, `${lines.map(([line]) => line).join("\n")}\n`])));
  assert.deepEqual(all.hazards.toSorted(), expected.toSorted());
  assert.deepEqual(all.bullets, all.hazards.map(bulletOf));

  const kept = "await new Promise((r) => setTimeout(r, 50));\n";
  const touched = hazardsBetween(
    { "test/[id].test.mjs": `${kept}await fetch("https://api.service.org/v1");\nkeep();\n` },
    { "test/[id].test.mjs": `${kept}keep();\nawait new Promise((r) => setTimeout(r, 60));\n` },
  );
  assert.deepEqual(touched.hazards, ["test/[id].test.mjs:3 setTimeout 60 ms"]);
  assert.deepEqual(touched.bullets, touched.hazards.map(bulletOf));
});
