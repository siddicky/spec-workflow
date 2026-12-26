/**
 * Compares two models of a guard exactly: the pinned checker writes every state and every step of both, and both lists are
 * followed together. Two models are the same when each configuration allows the same visible sequences of steps in both.
 */
import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { rulesOf, runChecker, withCopies } from "./mutation-judge.mjs";
import { modelShape, pinnedChecker, readModel } from "./replay-trace.mjs";

const DEFAULT_LIMIT_SEC = 900;
const READ_BYTES = 1024 * 1024;
const LONGEST_LISTED_INTERVAL = 10_000;

const NORMAL = "Normal.cfg";
const CONFIGURATION = /^(?:Normal|Broken(?:\..+)?)\.cfg$/;
const WITNESS = "Witness";

const OWN_PREFIX = "GC_";
const MODULE = `${OWN_PREFIX}Compare`;
const GRAPH_FILE = `${OWN_PREFIX}graph.dot`;
const STEP = `${OWN_PREFIX}step`;
const START = "Init";
const valueVariable = (definition) => `${OWN_PREFIX}of_${definition}`;

const WORD = /\w*[A-Za-z]\w*/g;
const NAME = /(?<![\\\w]|(?<!\.)\.)\w*[A-Za-z]\w*/g;
const OUTSIDE_ASCII = /[^\0-\x7F]/;
const BEHAVIOUR = /"[^"\n]*"|\b(?:SPECIFICATION|INIT|NEXT|CHECK_DEADLOCK)\s+\w+/g;

const GRAPH_HEAD = new Set(["strict digraph DiskGraph {", "nodesep=0.35;", "subgraph cluster_graph {", 'color="white";']);
const GRAPH_RANK = /^\{rank = same; (?:-?\d+;)+\}$/;
const GRAPH_END = "}";
const GRAPH_ENDS = 2;
const GRAPH_STEP = /^(-?\d+) -> (-?\d+) \[label="",color="black",fontcolor="black"\];$/;
const GRAPH_STATE = /^(-?\d+) \[label="([^"\\]*(?:\\.[^"\\]*)*)"(?:(,style = filled)\]|\];)$/;
const ASSIGNMENT = /^\/\\ (\w+) = /gm;
const VALUE_TOKEN = /\s*("[^"\\]*(?:\\.[^"\\]*)*"|<<|>>|\|->|:>|@@|\.\.|-?\d+(?!\w)|[A-Za-z_]\w*|[{}[\](),])/y;
const NUMBER = /^-?\d+$/;
const PLAIN_VALUE = /^["\w-]/;

class UnreadableGraph extends Error {}

/** One text for every way in which TLC writes an equal value: it orders sets and records by when it first met their strings. */
function canonical(text) {
  let at = 0;
  let token;
  const refuse = () => { throw new UnreadableGraph(`the checker wrote a value that cannot be read: ${text}`); };
  const advance = () => {
    VALUE_TOKEN.lastIndex = at;
    token = VALUE_TOKEN.exec(text)?.[1];
    if (token !== undefined) at = VALUE_TOKEN.lastIndex;
    else if (text.slice(at).trim()) refuse();
  };
  const take = (expected) => {
    if (token !== expected) refuse();
    advance();
  };
  const listUntil = (end, separator, readItem) => {
    const items = [];
    while (token !== end) {
      if (items.length) take(separator);
      items.push(readItem());
    }
    advance();
    return items;
  };
  const pairOf = (arrow) => () => {
    const key = readValue();
    take(arrow);
    return `${key} ${arrow} ${readValue()}`;
  };
  const setOf = (items) => `{${[...new Set(items)].sort().join(", ")}}`;
  const intervalFrom = (first) => {
    const last = token;
    if (!NUMBER.test(first) || !NUMBER.test(last ?? "")) refuse();
    advance();
    const size = Math.max(0, last - first + 1);
    return size > LONGEST_LISTED_INTERVAL ? `${first}..${last}` : setOf(Array.from({ length: size }, (_, n) => String(Number(first) + n)));
  };
  const readValue = () => {
    const first = token ?? refuse();
    advance();
    if (first === "<<") return `<<${listUntil(">>", ",", readValue).join(", ")}>>`;
    if (first === "{") return setOf(listUntil("}", ",", readValue));
    if (first === "[") return `[${listUntil("]", ",", pairOf("|->")).sort().join(", ")}]`;
    if (first === "(") return `(${listUntil(")", "@@", pairOf(":>")).sort().join(" @@ ")})`;
    if (!PLAIN_VALUE.test(first)) refuse();
    if (token !== "..") return first;
    advance();
    return intervalFrom(first);
  };
  advance();
  const value = readValue();
  return token === undefined ? value : refuse();
}

/** The number of each visible step, the same one for both models, and the step of each number. */
class Steps {
  #numbers = new Map();
  #steps = [];
  #values = new Map();

  /** The step into a state whose values are `written`: its name and inputs first, then one value for each of `columns`. */
  numberOf(written, columns) {
    const values = written.map((text) => this.#values.get(text) ?? this.#values.set(text, canonical(text)).get(text));
    const key = values.join("\n");
    if (!this.#numbers.has(key)) {
      const [, action, inputs] = /^<<"(\w+)", <<(.*)>>>>$/s.exec(values[0]) ?? [];
      if (!action) throw new UnreadableGraph(`the checker wrote a step without a name: ${values[0]}`);
      this.#numbers.set(key, this.#steps.length);
      this.#steps.push({ action, inputs, state: columns.map(({ name }, n) => `${name} = ${values[n + 1]}`).join(", ") });
    }
    return this.#numbers.get(key);
  }

  actionOf(number) {
    return this.#steps[number].action;
  }

  textOf(number) {
    const { action, inputs, state } = this.#steps[number];
    return `${action}${inputs ? `(${inputs})` : ""}: ${state}`;
  }
}

function* linesOf(file) {
  const handle = fs.openSync(file, "r");
  try {
    const decoder = new StringDecoder("utf8");
    const bytes = Buffer.allocUnsafe(READ_BYTES);
    let rest = "";
    for (let size = fs.readSync(handle, bytes); size > 0; size = fs.readSync(handle, bytes)) {
      const lines = (rest + decoder.write(bytes.subarray(0, size))).split("\n");
      rest = lines.pop();
      yield* lines;
    }
    rest += decoder.end();
    if (rest) yield rest;
  } finally {
    fs.closeSync(handle);
  }
}

/** The values that a state's label gives to `wanted`. The label has to give one to each of `variables` and to nothing else. */
function valuesIn(label, variables, wanted) {
  const text = label.replace(/\\(.)/g, (_, char) => (char === "n" ? "\n" : char));
  const found = [...text.matchAll(ASSIGNMENT)];
  const values = new Map(found.map((match, n) => [match[1], text.slice(match.index + match[0].length, found[n + 1]?.index)]));
  const complete = found[0]?.index === 0 && found.length === variables.length && variables.every((name) => values.has(name));
  if (!complete) throw new UnreadableGraph(`the checker wrote a state with other variables than the model has: ${label}`);
  return wanted.map((name) => values.get(name));
}

/**
 * The graph that the checker wrote: per state the number of the step that led to it (`seen`) and the states after it (`next`),
 * and the `starts`. Throws when a line is not one the checker writes, or when states or steps are missing.
 */
function readGraph({ file, ending, variables, columns, steps }) {
  if (!fs.existsSync(file)) throw new UnreadableGraph("the checker wrote no states");
  const graph = { steps, seen: [], next: [], starts: [], taken: 0 };
  const numbers = new Map();
  const wanted = [STEP, ...columns.map(({ variable }) => variable)];
  const numberOf = (id) => {
    if (!numbers.has(id)) {
      numbers.set(id, graph.next.length);
      graph.next.push([]);
    }
    return numbers.get(id);
  };
  let states = 0;
  let ends = 0;
  for (const line of linesOf(file)) {
    const step = GRAPH_STEP.exec(line);
    const state = step ? null : GRAPH_STATE.exec(line);
    if (line === GRAPH_END) ends += 1;
    else if (ends > 0) throw new UnreadableGraph(`the checker wrote a line after the end: ${line}`);
    else if (step) {
      graph.next[numberOf(step[1])].push(numberOf(step[2]));
      graph.taken += 1;
    } else if (state) {
      const number = numberOf(state[1]);
      if (graph.seen[number] !== undefined) throw new UnreadableGraph(`the checker wrote a state twice: ${line}`);
      graph.seen[number] = steps.numberOf(valuesIn(state[2], variables, wanted), columns);
      states += 1;
      if (state[3]) graph.starts.push(number);
    } else if (!GRAPH_HEAD.has(line) && !GRAPH_RANK.test(line)) throw new UnreadableGraph(`the checker wrote a line that cannot be read: ${line}`);
  }
  if (ends !== GRAPH_ENDS) throw new UnreadableGraph("the end of what the checker wrote is missing");
  if (states !== ending.distinct || states !== numbers.size) throw new UnreadableGraph(`the checker wrote ${states} states and reports ${ending.distinct}`);
  if (graph.taken !== ending.steps) throw new UnreadableGraph(`the checker wrote ${graph.taken} steps and reports ${ending.steps ?? "no number"}`);
  if (graph.starts.length === 0) throw new UnreadableGraph("the checker wrote no starting state");
  return graph;
}

/**
 * Follows two graphs whose `steps` are the same object from their starts, always with all the states that one visible sequence
 * can end in, so a difference in a hidden variable counts only when it shows. Returns `{answer}`: `same`; `different`, with
 * the first `step` that only one of them can take (`only`) and the steps before it (`after`); or `no answer` with a `reason`.
 */
export function followTogether(first, second, { limitSec = DEFAULT_LIMIT_SEC } = {}) {
  const until = performance.now() + limitSec * 1000;
  const met = new Set();
  const pairs = [];
  const groupsOf = (graph, states) => {
    const groups = new Map();
    for (const state of [...new Set(states)].sort((a, b) => a - b)) {
      const step = graph.seen[state];
      if (groups.has(step)) groups.get(step).push(state);
      else groups.set(step, [state]);
    }
    return groups;
  };
  const stepsTo = (last) => {
    const steps = [];
    for (let pair = last; pair; pair = pair.from) steps.push(first.steps.textOf(pair.step));
    return steps.reverse();
  };
  const differenceIn = (ofFirst, ofSecond, from) => {
    const [one, other] = [groupsOf(first, ofFirst), groupsOf(second, ofSecond)];
    for (const step of new Set([...one.keys(), ...other.keys()])) {
      const states = [one.get(step), other.get(step)];
      if (!states[0] || !states[1]) {
        return { answer: "different", only: states[0] ? "original" : "changed", step: first.steps.textOf(step), after: stepsTo(from) };
      }
      const id = states.map((group) => group.join()).join("/");
      if (met.has(id)) continue;
      met.add(id);
      pairs.push({ states, step, from });
    }
    return null;
  };
  const after = (graph, states) => states.flatMap((state) => graph.next[state]);

  let difference = differenceIn(first.starts, second.starts, null);
  for (let n = 0; n < pairs.length && !difference; n++) {
    if (performance.now() > until) return { answer: "no answer", reason: `the comparison did not end within ${limitSec} s` };
    const { states: [ofFirst, ofSecond] } = pairs[n];
    difference = differenceIn(after(first, ofFirst), after(second, ofSecond), pairs[n]);
  }
  return difference ?? { answer: "same" };
}

/** The names that `names` lead to through the definitions of the model, themselves included. */
function namesReadFrom(model, names) {
  const read = new Set();
  const todo = [...names];
  while (todo.length) {
    const name = todo.pop();
    if (read.has(name)) continue;
    read.add(name);
    for (const { code } of [model.defs.get(name), ...(model.inner.get(name) ?? [])].filter(Boolean)) todo.push(...(code.match(WORD) ?? []));
  }
  return read;
}

function configurationsOf(dir) {
  const names = fs.readdirSync(dir).filter((name) => CONFIGURATION.test(name)).sort((a, b) => (b === NORMAL) - (a === NORMAL) || (a < b ? -1 : 1));
  return new Map(names.map((name) => [name, fs.readFileSync(path.join(dir, name), "utf8")]));
}

const rulesAndWitness = (configurations) => [...[...configurations.values()].flatMap((text) => rulesOf(text).rules), WITNESS];

function viewProblems(model, view) {
  if (!Array.isArray(view) || view.length === 0) return ["the view names nothing"];
  return view.flatMap((name) => {
    if (model.variables.includes(name)) return [];
    const definition = model.defs.get(name);
    if (!definition) return [`the view names ${name}, which is neither a variable nor a definition of the model`];
    return definition.plain ? [] : [`the view names ${name}, a definition with parameters`];
  });
}

/** A model as this comparison needs it, with the `problems` for which it cannot be compared. */
function readGuard(dir, view) {
  const model = readModel(dir);
  const configurations = configurationsOf(dir);
  const shapes = new Map([...configurations].map(([name, text]) => [name, modelShape(model, text)]));
  const problems = [...model.problems, ...[...shapes].flatMap(([name, shape]) => shape.problems.map((problem) => `${name}: ${problem}`)), ...viewProblems(model, view)];
  if (!configurations.has(NORMAL)) problems.push(`there is no ${NORMAL}`);
  if (!model.defs.has(WITNESS)) problems.push(`there is no definition ${WITNESS}`);
  for (const word of model.words) if (word.startsWith(OWN_PREFIX)) problems.push(`${word} starts with ${OWN_PREFIX}, which the comparison uses`);
  const texts = [...[...model.defs.values(), ...[...model.inner.values()].flat()].map(({ text }) => text), ...[...configurations.values()].map((text) => rulesOf(text).rest)];
  if (texts.some((text) => OUTSIDE_ASCII.test(text))) problems.push("it has a character outside ASCII, which the checker may write as another one");
  return { dir, model, configurations, shapes, problems };
}

const isDefined = (guards, name) => guards.every(({ model }) => !model.variables.includes(name));

/** What is seen of a state in every one of `guards`: a `name` and the `variable` that has its value. */
function columnsOf(guards, view) {
  const read = guards.flatMap(({ model, configurations }) => [...namesReadFrom(model, [...rulesAndWitness(configurations), ...view])]
    .filter((name) => model.variables.includes(name)));
  const definitions = [...new Set(view)].filter((name) => isDefined(guards, name));
  return [...[...new Set(read)].map((name) => ({ name, variable: name })), ...definitions.map((name) => ({ name, variable: valueVariable(name) }))];
}

function problemOf(guards, view) {
  const [first, ...others] = guards;
  const listed = (names) => [...names].sort().join(", ");
  for (const [n, { problems }] of guards.entries()) {
    if (problems.length) return `the ${n === 0 ? "original" : "changed"} model cannot be compared: ${[...new Set(problems)].join("; ")}`;
  }
  for (const other of others) {
    if (listed(first.configurations.keys()) !== listed(other.configurations.keys())) return "the two models do not have the same configurations";
  }
  const missing = columnsOf(guards, view).find(({ name, variable }) => name === variable && guards.some(({ model }) => !model.variables.includes(name)));
  return missing && `only one of the two models has the variable ${missing.name}`;
}

function* namesOfLength(length) {
  for (const letter of "ZYXWVUTSRQPONMLKJIHGFEDCBAzyxwvutsrqponmlkjihgfedcba") {
    for (let n = 0; n < Math.min(36 ** (length - 1), 1000); n++) yield letter + (length > 1 ? n.toString(36).padStart(length - 1, "0") : "");
  }
}

/** Names as long as the ones they stand for: TLA+ reads the lists in a copied `Next` by column. */
function twinNames(model, names) {
  const twins = new Map();
  const taken = new Set(model.words);
  for (const name of names) {
    const twin = namesOfLength(name.length).find((candidate) => !taken.has(candidate));
    if (!twin) return null;
    taken.add(twin);
    twins.set(name, twin);
  }
  return twins;
}

function withTwins(definition, twins) {
  const { code, text } = definition;
  let copy = "";
  let at = 0;
  for (const { 0: name, index } of code.matchAll(NAME)) {
    if (!twins.has(name)) continue;
    copy += text.slice(at, index) + twins.get(name);
    at = index + name.length;
  }
  return copy + text.slice(at);
}

/**
 * The model with a copy of its `Next` in which every action also stores its name and its inputs, and the configuration for it.
 * The action `without` can never happen in it.
 */
function labelledModel({ model, configurations, shapes }, name, columns, without) {
  const { init, next, actions, idle } = shapes.get(name);
  const twins = twinNames(model, [next, ...actions, ...idle]);
  if (!twins) return null;
  const definitions = columns.filter(({ name: column, variable }) => column !== variable);
  const copyOfAction = (action) => {
    const inputs = model.defs.get(action).params.map((_, n) => `${OWN_PREFIX}in${n + 1}`).join(", ");
    const call = inputs && `(${inputs})`;
    const stored = [`${STEP}' = <<"${action}", <<${inputs}>>>>`, ...definitions.map(({ name: column, variable }) => `${variable}' = ${column}'`)];
    return `${twins.get(action)}${call} == ${action === without ? "FALSE /\\ " : ""}${action}${call} /\\ ${stored.join(" /\\ ")}`;
  };
  const starts = [init, `${STEP} = <<"${START}", <<>>>>`, ...definitions.map(({ name: column, variable }) => `${variable} = ${column}`)];
  const module = `---- MODULE ${MODULE} ----
EXTENDS Rules
VARIABLES ${[STEP, ...definitions.map(({ variable }) => variable)].join(", ")}
${[...actions, ...idle].map(copyOfAction).join("\n")}
${withTwins(model.defs.get(next), twins)}

${OWN_PREFIX}Init == ${starts.join(" /\\ ")}
====
`;
  const constants = rulesOf(configurations.get(name)).rest.replace(BEHAVIOUR, (part) => (part.startsWith('"') ? part : ""));
  return {
    files: { [`${MODULE}.tla`]: module, [`${MODULE}.cfg`]: `${constants}\nINIT ${OWN_PREFIX}Init\nNEXT ${twins.get(next)}\n` },
    variables: [...model.variables, STEP, ...definitions.map(({ variable }) => variable)],
  };
}

/**
 * The `graph` of a model under one configuration, or the `reason` why there is none; `checkerFailed` when that lies with the
 * checker and not with the model, so that another try may give one.
 */
function graphOf(guard, name, { checker, scratch, columns, steps, limitSec, without }) {
  const labelled = labelledModel(guard, name, columns, without);
  if (!labelled) return { reason: "there are no free names for a copy of its Next", checkerFailed: false };
  return runChecker({
    checker, scratch, limitSec, dir: guard.dir, module: MODULE, config: `${MODULE}.cfg`, files: labelled.files,
    options: ["-deadlock", "-dump", "dot", GRAPH_FILE],
    read(ending, work) {
      if (ending.kind !== "clean") return { reason: ending.reason ?? `${ending.rule} is violated`, checkerFailed: ending.kind === "failed" };
      try {
        return { graph: readGraph({ file: path.join(work, GRAPH_FILE), ending, variables: labelled.variables, columns, steps }) };
      } catch (err) {
        if (!(err instanceof UnreadableGraph)) throw err;
        return { reason: err.message, checkerFailed: true };
      }
    },
  });
}

const NO_STEP = { reason: "the model has no step", checkerFailed: false };
const graphWithSteps = (...given) => {
  const answer = graphOf(...given);
  return answer.graph?.taken === 0 ? NO_STEP : answer;
};

const limitOf = (limitSec, name) => (typeof limitSec === "number" ? limitSec : limitSec?.[name]) ?? DEFAULT_LIMIT_SEC;

/**
 * Compares the models in the folders `original` and `changed` under `Normal.cfg` and every broken configuration, each without
 * its rules. Seen of a state is every variable that a rule of any configuration, the witness or a definition of the `view`
 * reads, and every name of the view; of a step its action, its inputs and the state it leads to. `limitSec` holds for each
 * start of the checker and for each comparison, or is an object with the limit per configuration.
 *
 * Only reads both folders, and throws before anything is written when one holds an entry that is neither a regular file nor a
 * folder. Returns `{answer}`:
 * - `same`, when both models allow the same visible sequences under every configuration;
 * - `different`, with the `config`, the first `step` that `only` one model (`original` or `changed`) can take, and the steps
 *   before it (`after`);
 * - `no answer`, with the `reason`, and `checkerFailed` when another try may give an answer.
 */
export function compareModels({ original, changed, view, limitSec }) {
  return withCopies([{ modelDir: original }, { modelDir: changed }], (dirs, scratch) => {
    const guards = dirs.map((dir) => readGuard(dir, view));
    const problem = problemOf(guards, view);
    if (problem) return { answer: "no answer", reason: problem, checkerFailed: false };
    const checker = pinnedChecker();
    const columns = columnsOf(guards, view);
    for (const config of guards[0].configurations.keys()) {
      const options = { checker, scratch, columns, steps: new Steps(), limitSec: limitOf(limitSec, config) };
      const graphs = [];
      for (const [n, guard] of guards.entries()) {
        const { graph, reason, checkerFailed } = graphWithSteps(guard, config, options);
        if (!graph) return { answer: "no answer", reason: `${config}, ${n === 0 ? "original" : "changed"} model: ${reason}`, checkerFailed };
        graphs.push(graph);
      }
      const { answer, ...rest } = followTogether(...graphs, options);
      if (answer === "no answer") return { answer, reason: `${config}: ${rest.reason}`, checkerFailed: false };
      if (answer !== "same") return { answer, config, ...rest };
    }
    return { answer: "same" };
  });
}

/**
 * Whether the comparison tells the model in the folder `original` from a copy in which one action can never happen, for every
 * action that occurs under each configuration, and finds the model the same as itself. Under `Normal.cfg` an action has to
 * occur that is not only a step that changes nothing. Such a copy may be left with starts and no step at all. `view` and
 * `limitSec` are those of `compareModels`; the copies have the limit of their configuration. `onRun` gets
 * `{run, seconds, ending, detail}` after each check, and its last call tells the check that did not give what it has to.
 * `compare` stands in for `followTogether` and also gets the `config` and the action `without` which the second model is.
 */
export function selfCheck(original, { view, limitSec, onRun, compare = followTogether }) {
  return withCopies([{ modelDir: original }], ([dir], scratch) => {
    const guard = readGuard(dir, view);
    const checked = (run, ask) => {
      const from = performance.now();
      const { ending, detail = null } = ask();
      onRun?.({ run, seconds: (performance.now() - from) / 1000, ending, detail });
      return ending === "expected";
    };
    const problem = problemOf([guard], view);
    if (problem) return checked("model", () => ({ ending: "no answer", detail: problem }));

    const checker = pinnedChecker();
    const columns = columnsOf([guard], view);
    return [...guard.configurations.keys()].every((config) => {
      const options = { checker, scratch, columns, steps: new Steps(), limitSec: limitOf(limitSec, config) };
      const expect = (expected, graph, other, without) => {
        const { answer, reason } = compare(graph, other, { limitSec: options.limitSec, config, without });
        return answer === expected ? { ending: "expected" } : { ending: answer, detail: reason ?? `the comparison says ${answer}, not ${expected}` };
      };
      let whole;
      const isSame = checked(config, () => {
        const { graph, reason } = graphWithSteps(guard, config, options);
        if (!graph) return { ending: "no answer", detail: reason };
        whole = graph;
        return expect("same", graph, graph);
      });
      if (!isSame) return false;

      const occurring = new Set(whole.next.flat().map((state) => options.steps.actionOf(whole.seen[state])));
      const { actions } = guard.shapes.get(config);
      if (config === NORMAL && !actions.some((action) => occurring.has(action))) {
        return checked(config, () => ({ ending: "no action", detail: `no action occurs under ${config}` }));
      }
      return [...occurring].every((without) => checked(`${config} without ${without}`, () => {
        const { graph, reason } = graphOf(guard, config, { ...options, without });
        return graph ? expect("different", whole, graph, without) : { ending: "no answer", detail: reason };
      }));
    });
  });
}

/**
 * Whether `change`, an entry of `mutationsOf` with the name of its `file`, lies in a definition of the model in the folder
 * `model` that a rule of any configuration or the witness reads, directly or through other definitions. Such a change can
 * alter what the guard claims without altering a step, so it is never equivalent, whatever `compareModels` says.
 */
export function touchesRule(model, change) {
  return withCopies([{ modelDir: model }, { modelDir: model, change }], (dirs) => {
    const models = dirs.map(readModel);
    if (models.some(({ problems }) => problems.length)) return true;
    const names = rulesAndWitness(configurationsOf(dirs[0]));
    const textOf = ({ defs, inner }, name) => JSON.stringify([defs.get(name), ...(inner.get(name) ?? [])].map((definition) => definition?.text));
    return models.some((one) => [...namesReadFrom(one, names)].some((name) => textOf(models[0], name) !== textOf(models[1], name)));
  });
}
