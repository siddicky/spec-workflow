import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { TOKEN, readModel } from "./replay-trace.mjs";

const RULES_FILE = "Rules.tla";
const WITNESS = "Witness";
// The backslash operators that the parser of the pinned checker knows. It takes the longest one that a word starts with and
// needs no space after it: `\inS` is `\in S`.
const OPERATORS = ("A AA E EE X approx asymp bigcirc bullet cap cdot circ cong cup div doteq equiv geq gg in intersect land leq ll "
  + "lnot lor neg notin o odot ominus oplus oslash otimes prec preceq propto sim simeq sqcap sqcup sqsubset sqsubseteq sqsupset "
  + "sqsupseteq star subset subseteq succ succeq supset supseteq times union uplus wr").split(" ").sort((a, b) => b.length - a.length);
const LEXEME = new RegExp([
  String.raw`"(?:\\.|[^"\\\n])*"`,
  String.raw`\\\\`,
  String.raw`\\\/`,
  String.raw`\\(?:${OPERATORS.join("|")})`,
  String.raw`\\`,
  String.raw`[WS]F_`,
  String.raw`(?<=(?<!\[)\]|>>)_`,
  String.raw`\[\]`,
  String.raw`\|->`,
  String.raw`\.{2,3}`,
  String.raw`\^[+*#]`,
  String.raw`@@`,
  String.raw`\((?:\+|-|\.|\/|\\X)\)`,
  TOKEN.source,
].join("|"), "g");
const NAME = /^\w*[A-Za-z]\w*$/;
const JUNCTIONS = new Set(["/\\", "\\/", "\\land", "\\lor"]);
const EXPRESSION_KEYWORDS = new Set(("ASSUME ASSUMPTION AXIOM CASE COROLLARY DOMAIN ELSE ENABLED HAVE IF IN LEMMA LET OTHER PROPOSITION "
  + "PROVE SUBSET SUFFICES THEN THEOREM UNCHANGED UNION WITNESS").split(" "));
const OPERAND_END = /^(?:\w+|".*"|[)\]}'@]|>>|\^[+*#])$/;
const endsOperand = (lexeme) => OPERAND_END.test(lexeme) && !EXPRESSION_KEYWORDS.has(lexeme);
// `a (+) b == ...` defines an operator that `readModel` takes for a definition of `b`.
const PARENTHESISED_OPERATOR = /\((?:\+|-|\.|\/|\\X)\)\s*$/;
const STANDARD_MODULES = "Bags FiniteSets Integers Naturals Randomization RealTime Reals Sequences TLC Toolbox".split(" ");
const EXTENDS = /^EXTENDS\s+(\w+(?:\s*,\s*\w+)*)/;
// The names that the standard modules of the pinned checker bring into a module that extends them.
const STANDARD_NAMES = new Set(("Any Append Assert BagCardinality BagIn BagOfAll BagToSet BagUnion Cardinality CopiesIn EmptyBag Head "
  + "Infinity Int IsABag IsFiniteSet JavaTime Len Nat Permutations Print PrintT RTBound RTnow RandomElement RandomSetOfSubsets "
  + "RandomSubset Real SelectSeq Seq SetToBag SortSeq SubBag SubSeq TLCEval TLCGet TLCSet Tail TestRandomSetOfSubsets ToString "
  + "_TEPosition _TETrace now").split(" "));

const isField = (lexemes, i) =>
  lexemes[i - 1] === "." || (["[", ","].includes(lexemes[i - 1]) && ["|->", ":"].includes(lexemes[i + 1]));

const readsOf = (code) => code.match(LEXEME)
  .filter((lexeme, i, lexemes) => NAME.test(lexeme) && lexemes[i + 1] !== "::" && !isField(lexemes, i));

function definitionsOf(parts) {
  return Map.groupBy(parts.filter(({ name }) => name !== null), ({ name }) => name);
}

function readFrom(definitions, roots) {
  const read = new Set();
  const todo = [...roots];
  while (todo.length) {
    const name = todo.pop();
    if (read.has(name) || !definitions.has(name)) continue;
    read.add(name);
    todo.push(...definitions.get(name).flatMap(({ code }) => readsOf(code)));
  }
  return read;
}

// The parser of the pinned checker takes a tab to the next multiple of 8.
const columnAfter = (stretch) => stretch.split("").reduce((column, char) => column + (char === "\t" ? 8 - (column % 8) : 1), 0);

/**
 * The tokens of a part, each with where it stands against every list bullet before it: 1 right of the bullet, 0 at its column, -1
 * left of it. That is all TLA+ takes from columns. `lead` is what stands before the part on its first line.
 */
function shapeOf({ code, text }, lead) {
  const bullets = [];
  let previous;
  return [...code.matchAll(LEXEME)].map(({ 0: found, index }) => {
    const token = text.slice(index, index + found.length);
    const lineStart = code.lastIndexOf("\n", index) + 1;
    const at = columnAfter((lineStart === 0 ? lead : "") + text.slice(lineStart, index));
    const columns = bullets.map((bullet) => Math.sign(at - bullet.at));
    const isBullet = JUNCTIONS.has(found) && !endsOperand(previous);
    if (isBullet) bullets.push({ at, token: found });
    previous = found;
    return [token, columns];
  });
}

const leadOf = (dir, { file, line, column }) =>
  fs.readFileSync(path.join(dir, file), "utf8").split(/\r\n?|\n/)[line - 1].slice(0, column - 1);

const hashOf = (dir, parts) =>
  crypto.createHash("sha256").update(JSON.stringify(parts.map((part) => shapeOf(part, leadOf(dir, part))))).digest("hex");

// `readModel` reads the top of the folder only, so what any other module's names mean cannot be told.
function unreadImports(dir, parts) {
  const readable = new Set([...STANDARD_MODULES, ...fs.readdirSync(dir).filter((name) => name.endsWith(".tla")).map((name) => name.slice(0, -4))]);
  return parts.flatMap(({ file, code }) => (EXTENDS.exec(code)?.[1].split(",") ?? []).map((module) => module.trim())
    .filter((module) => !readable.has(module)).map((module) => `${file} extends ${module}, which cannot be read`));
}

function unreadable(dir, model, ruleNames) {
  const misspelled = fs.readdirSync(dir).filter((name) => /\.tla$/i.test(name) && !name.endsWith(".tla")).sort();
  const operator = model.parts.find(({ code }) => PARENTHESISED_OPERATOR.test(code));
  const definitions = definitionsOf(model.parts);
  const missing = ruleNames.filter((name) => !definitions.has(name));
  return [
    ...model.problems,
    ...unreadImports(dir, model.parts),
    ...misspelled.map((name) => `the extension of ${name} is not written .tla`),
    ...(operator ? [`${operator.file} defines an operator whose name cannot be read`] : []),
    ...missing.map((name) => `rule ${name} was not found`),
  ].join("; ");
}

// Which definition a name means would take the imports to tell, so a name with two possible meanings is a problem.
function ambiguity(name, definitions, { constants, variables }, configured) {
  const files = [...new Set((definitions.get(name) ?? []).map(({ file }) => file))];
  const meanings = [
    ...(files.length ? [`defined in ${files.join(" and ")}`] : []),
    ...(constants.includes(name) ? ["declared as a constant"] : configured.includes(name) ? ["set by Normal.cfg"] : []),
    ...(variables.includes(name) ? ["declared as a variable"] : []),
    ...(files.length && STANDARD_NAMES.has(name) ? ["in a standard module"] : []),
  ];
  return files.length > 1 || meanings.length > 1 ? `${name} is ${meanings.join(" and ")}` : null;
}

/**
 * Every definition outside Rules.tla that one of the rules or `Witness` reads, directly or through others, as
 * `{definitions: {<name>: {file, sha256}}, problem: null}`. The hash covers the tokens and the grouping by columns, not comments.
 * When the model in `dir` cannot be read well enough to tell, `definitions` is null and `problem` says why. That includes a name
 * they read that is defined in two modules, defined and also declared or standard, or a variable that is also a constant or is
 * set by Normal.cfg, whose names are `configured`.
 */
export function ruleReads(dir, ruleNames, configured = []) {
  try {
    const model = readModel(dir);
    const problem = unreadable(dir, model, ruleNames);
    if (problem) return { definitions: null, problem };
    const definitions = definitionsOf(model.parts);
    const read = [...readFrom(definitions, [...ruleNames, WITNESS])].sort();
    const words = new Set(read.flatMap((name) => definitions.get(name).flatMap(({ code }) => readsOf(code))));
    const ambiguous = [...words].sort().flatMap((name) => ambiguity(name, definitions, model, configured) ?? []);
    if (ambiguous.length) return { definitions: null, problem: ambiguous.join("; ") };
    const entries = read.flatMap((name) => {
      const parts = definitions.get(name).filter(({ file }) => file !== RULES_FILE);
      return parts.length ? [[name, { file: parts[0].file, sha256: hashOf(dir, parts) }]] : [];
    });
    return { definitions: Object.fromEntries(entries), problem: null };
  } catch (err) {
    return { definitions: null, problem: `the model cannot be read: ${err.message}` };
  }
}

const isModulePath = (file) => /\.tla$/i.test(file) && !file.split("/").some((part) => ["", ".", ".."].includes(part));

/** The sha256 of every `.tla` file of a model, in any spelling of the extension and at any depth, by path, from the files that an attempt lists. */
export const modulesOf = (files) => new Map((Array.isArray(files) ? files : [])
  .filter((file) => typeof file?.path === "string" && isModulePath(file.path))
  .map((file) => [file.path, file.sha256]));

/** The `.tla` files other than the Rules.tla at the top that two such lists do not give the same sha256, in order. */
export function changedModules(was, now) {
  const [before, after] = [was, now].map(modulesOf);
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((name) => name !== RULES_FILE && before.get(name) !== after.get(name)).sort();
}

/**
 * The definitions whose file or sha256 differs between two results of `ruleReads`, each `{name, file, sha256}`; `sha256` is null
 * for one that is gone.
 */
export function changedDefinitions(was, now) {
  const own = (definitions, name) => (Object.hasOwn(definitions, name) ? definitions[name] : undefined);
  return [...new Set([...Object.keys(was), ...Object.keys(now)])].sort()
    .filter((name) => own(was, name)?.sha256 !== own(now, name)?.sha256 || own(was, name)?.file !== own(now, name)?.file)
    .map((name) => ({ name, file: (own(now, name) ?? own(was, name)).file, sha256: own(now, name)?.sha256 ?? null }));
}

/**
 * For each rule by itself, the definitions that it is or reads, in any module, that name one of the `switches`:
 * `{definition, file, constant}` with the file whose definition names the constant. A definition that two rules read is listed for
 * each. Empty when the model cannot be read.
 */
export function switchUses(dir, ruleNames, switches) {
  try {
    const definitions = definitionsOf(readModel(dir).parts);
    const usesOf = (definition) => [...Map.groupBy(definitions.get(definition), ({ file }) => file)].flatMap(([file, parts]) => {
      const words = new Set(parts.flatMap(({ code }) => readsOf(code)));
      return switches.filter((constant) => words.has(constant)).map((constant) => ({ definition, file, constant }));
    });
    return ruleNames.flatMap((rule) => [...readFrom(definitions, [rule])].sort().flatMap(usesOf));
  } catch {
    return [];
  }
}
