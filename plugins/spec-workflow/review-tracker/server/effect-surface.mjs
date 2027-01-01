import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { maskCommentsAndTypes, maskLanguageOf, maskNonCode } from "./mutation-rules.mjs";
import { testPathMatcher } from "./test-paths.mjs";

export const EFFECT_KINDS = ["fs", "net", "clock", "env", "process", "db", "deps"];
const CODE_KINDS = EFFECT_KINDS.filter((kind) => kind !== "deps");

const byText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

/**
 * Reads the value of a plan step's `Effects:` line.
 * @param {string} raw `none`, or names of `EFFECT_KINDS` separated by commas or spaces
 * @returns {{declared: string[], problems: string[]}} the known names, sorted and each once, and what is wrong with the rest
 */
export function parseEffectsLine(raw) {
  const names = String(raw ?? "").split(/[\s,]+/).filter(Boolean);
  if (names.length === 0) return { declared: [], problems: [`no effects named: write none, or some of ${EFFECT_KINDS.join(", ")}`] };
  if (names.length === 1 && names[0] === "none") return { declared: [], problems: [] };
  const problems = [...new Set(names)].filter((name) => !EFFECT_KINDS.includes(name)).map((name) =>
    name === "none" ? "none cannot stand beside other effects" : `unknown effect "${name}": use none, or some of ${EFFECT_KINDS.join(", ")}`);
  return { declared: [...new Set(names)].filter((name) => EFFECT_KINDS.includes(name)).sort(), problems };
}

const LOCKFILES = new Set([
  "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "uv.lock", "poetry.lock",
  "Pipfile.lock", "Cargo.lock", "go.sum", "composer.lock",
]);
const REQUIREMENTS = /(?:^|\/)(?:requirements[^/]*|requirements\/(?:[^/]+\/)*[^/]+)\.txt$/;

const isTable = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const entriesOf = (value) => (isTable(value) ? Object.entries(value) : []);
const listOf = (value) => (Array.isArray(value) ? value : []);

function sortedKeys(value) {
  if (Array.isArray(value)) return value.map(sortedKeys);
  return isTable(value) ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => byText(left, right)).map(([key, held]) => [key, sortedKeys(held)])) : value;
}
const versionText = (value) => (typeof value === "string" ? value : JSON.stringify(sortedKeys(value)));

const addTable = (add, section, table) => {
  for (const [name, version] of entriesOf(table)) add(section, name, versionText(version));
};

function readPackageJson(text, add) {
  const doc = JSON.parse(text);
  for (const section of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies", "overrides", "resolutions"]) {
    addTable(add, section, doc[section]);
  }
  addTable(add, "pnpm.overrides", doc.pnpm?.overrides);
  const bundled = doc.bundleDependencies ?? doc.bundledDependencies;
  const bundledNames = bundled === true ? Object.keys(doc.dependencies ?? {}) : listOf(bundled);
  for (const name of bundledNames) add("bundleDependencies", name, "bundled");
}

function readComposerJson(text, add) {
  const doc = JSON.parse(text);
  for (const section of ["require", "require-dev", "replace", "conflict", "provide"]) addTable(add, section, doc[section]);
}

const TOML_ESCAPES = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", e: "\x1b" };
const TOML_BARE_KEY = /[\w-]+/y;
const TOML_SCALAR = /[^,\]}#\r\n]+/y;
const TOML_GAP = /(?:\s|#.*)*/y;
const TOML_INLINE_GAP = /[ \t]*/y;

function parseToml(text) {
  const root = Object.create(null);
  let at = 0;
  const take = (pattern) => {
    pattern.lastIndex = at;
    const found = pattern.exec(text)?.[0];
    if (found !== undefined) at += found.length;
    return found;
  };
  const takes = (token) => text.startsWith(token, at) && Boolean((at += token.length));
  const expect = (token) => {
    if (!takes(token)) throw new Error(`TOML: expected ${token} at ${at}`);
  };

  const string = () => {
    const quote = text[at];
    const close = text.startsWith(quote.repeat(3), at) ? quote.repeat(3) : quote;
    at += close.length;
    const from = at;
    while (!text.startsWith(close, at)) {
      if (at >= text.length || (close === quote && text[at] === "\n")) throw new Error(`TOML: a string stays open at ${from}`);
      at += quote === '"' && text[at] === "\\" ? 2 : 1;
    }
    while (close !== quote && text[at + close.length] === quote) at++;
    const held = text.slice(from, at);
    at += close.length;
    const shown = close === quote ? held : held.replace(/^\r?\n/, "");
    return quote === "'" ? shown : shown.replace(/\\(?:u([\da-fA-F]{4})|U([\da-fA-F]{8})|[ \t]*\r?\n\s*|([^]))/g, (_, short, long, char) =>
      short ?? long ? String.fromCodePoint(Number.parseInt(short ?? long, 16)) : char === undefined ? "" : TOML_ESCAPES[char] ?? char);
  };
  const key = () => {
    const parts = [];
    do {
      take(TOML_INLINE_GAP);
      const part = text[at] === '"' || text[at] === "'" ? string() : take(TOML_BARE_KEY);
      if (part === undefined) throw new Error(`TOML: expected a key at ${at}`);
      parts.push(part);
      take(TOML_INLINE_GAP);
    } while (takes("."));
    return parts;
  };
  const tableAt = (table, parts) => parts.reduce((held, part) => {
    const next = (held[part] ??= Object.create(null));
    const last = Array.isArray(next) ? next.at(-1) : next;
    if (!isTable(last)) throw new Error(`TOML: ${part} is no table`);
    return last;
  }, table);
  const assign = (table) => {
    const parts = key();
    expect("=");
    take(TOML_INLINE_GAP);
    tableAt(table, parts.slice(0, -1))[parts.at(-1)] = value();
  };
  const sequence = (close, readItem) => {
    at++;
    for (take(TOML_GAP); !takes(close); take(TOML_GAP)) {
      readItem();
      take(TOML_GAP);
      if (!takes(",") && text[at] !== close) throw new Error(`TOML: expected , or ${close} at ${at}`);
    }
  };
  function value() {
    const char = text[at];
    if (char === '"' || char === "'") return string();
    if (char === "[") {
      const items = [];
      sequence("]", () => items.push(value()));
      return items;
    }
    if (char === "{") {
      const table = Object.create(null);
      sequence("}", () => assign(table));
      return table;
    }
    const scalar = take(TOML_SCALAR);
    if (scalar === undefined) throw new Error(`TOML: expected a value at ${at}`);
    return scalar.trim();
  }

  let table = root;
  for (take(TOML_GAP); at < text.length; take(TOML_GAP)) {
    if (takes("[[")) {
      const parts = key();
      expect("]]");
      const items = (tableAt(root, parts.slice(0, -1))[parts.at(-1)] ??= []);
      if (!Array.isArray(items)) throw new Error(`TOML: ${parts.join(".")} is no list of tables`);
      items.push((table = Object.create(null)));
    } else if (takes("[")) {
      table = tableAt(root, key());
      expect("]");
    } else assign(table);
  }
  return root;
}

const PYTHON_QUOTED_OR_GAP = /("[^"]*"|'[^']*')|\s*([<>=!~,;@()[\]])\s*|\s+/g;
const PYTHON_REQUIREMENT = /^([A-Za-z0-9](?:[\w.-]*[A-Za-z0-9])?)\s*(?=$|[[<>=!~@;(]|--)(.*)$/s;

function pythonRequirement(text) {
  const found = PYTHON_REQUIREMENT.exec(text.trim());
  if (!found) return null;
  const version = found[2].replace(PYTHON_QUOTED_OR_GAP, (_, quoted, mark) => quoted ?? mark ?? " ").trim();
  return { name: found[1].toLowerCase().replace(/[-_.]+/g, "-"), version: version || "*" };
}

function addRequirements(add, section, list) {
  for (const item of listOf(list)) {
    const text = versionText(item);
    const { name, version } = pythonRequirement(text) ?? { name: text, version: text };
    add(section, name, version);
  }
}

function readPyproject(text, add) {
  const doc = parseToml(text);
  const addGroups = (section, groups, listIn = (group) => group) => {
    for (const [name, group] of entriesOf(groups)) addRequirements(add, `${section}.${name}`, listIn(group));
  };
  addRequirements(add, "build-system.requires", doc["build-system"]?.requires);
  addRequirements(add, "project.dependencies", doc.project?.dependencies);
  addGroups("project.optional-dependencies", doc.project?.["optional-dependencies"]);
  addGroups("dependency-groups", doc["dependency-groups"]);

  const { poetry, uv, pdm, hatch } = doc.tool ?? {};
  addTable(add, "tool.poetry.dependencies", poetry?.dependencies);
  addTable(add, "tool.poetry.dev-dependencies", poetry?.["dev-dependencies"]);
  for (const [name, group] of entriesOf(poetry?.group)) addTable(add, `tool.poetry.group.${name}.dependencies`, group?.dependencies);
  for (const section of ["dev-dependencies", "constraint-dependencies", "override-dependencies"]) {
    addRequirements(add, `tool.uv.${section}`, uv?.[section]);
  }
  addTable(add, "tool.uv.sources", uv?.sources);
  addGroups("tool.pdm.dev-dependencies", pdm?.["dev-dependencies"]);
  addGroups("tool.hatch.envs", hatch?.envs, (env) => [...listOf(env?.dependencies), ...listOf(env?.["extra-dependencies"])]);
}

const REQUIREMENT_OPTION = /^(-r|-c|-e|--requirement|--constraint|--editable)(?:\s+|=|(?<=^-[rce]))(.+)$/;
const REQUIREMENT_LOCATION = /^(?:[a-z][a-z+]*:\/\/|\.{0,2}\/|\S+\.(?:whl|zip|tar\.gz)(?:\s|$))/i;

function readRequirements(text, add) {
  for (const line of text.replace(/\\\r?\n/g, " ").split(/\r?\n/)) {
    const shown = line.replace(/(?:^|\s)#.*$/, "").trim();
    const option = REQUIREMENT_OPTION.exec(shown);
    const requirement = option ? null : pythonRequirement(shown);
    if (requirement && !REQUIREMENT_LOCATION.test(shown)) add("requirements", requirement.name, requirement.version);
    else if (option || REQUIREMENT_LOCATION.test(shown)) add("requirements", /[#&]egg=([\w.-]+)/.exec(shown)?.[1] ?? shown, shown);
  }
}

function readCargo(text, add) {
  const doc = parseToml(text);
  const addCrates = (section, crates) => {
    for (const [name, spec] of entriesOf(crates)) {
      const isOnlyVersion = isTable(spec) && Object.keys(spec).join() === "version";
      add(section, name, versionText(isOnlyVersion ? spec.version : spec));
    }
  };
  const addSections = (prefix, table) => {
    for (const section of ["dependencies", "dev-dependencies", "dev_dependencies", "build-dependencies", "build_dependencies"]) {
      addCrates(prefix + section, table?.[section]);
    }
  };
  addSections("", doc);
  for (const [name, target] of entriesOf(doc.target)) addSections(`target.${name}.`, target);
  addCrates("workspace.dependencies", doc.workspace?.dependencies);
  for (const [registry, crates] of entriesOf(doc.patch)) addCrates(`patch.${registry}`, crates);
  addCrates("replace", doc.replace);
}

const GO_MOD_WORD = /\/\/.*|"(?:\\.|[^"\\])*"|`[^`]*`|[()]|(?:(?!\/\/)[^\s"`()])+/g;

function readGoMod(text, add) {
  let block = null;
  for (const line of text.split(/\r?\n/)) {
    const words = [...line.matchAll(GO_MOD_WORD)].filter(([word]) => !word.startsWith("//")).map(([word]) => word.replace(/^(["`])(.*)\1$/, "$2"));
    if (words.length === 0) continue;
    if (words[0] === ")") {
      block = null;
      continue;
    }
    const [directive, ...rest] = block ? [block, ...words] : words;
    if (rest[0] === "(") block = directive;
    else if (directive === "replace") {
      const arrow = rest.indexOf("=>");
      add(directive, rest.slice(0, arrow).join(" "), rest.slice(arrow + 1).join(" "));
    } else if (directive === "require" || directive === "exclude") add(directive, rest[0], rest[1] ?? "");
    else if (directive === "tool") add(directive, rest[0], rest[0]);
  }
}

const MANIFEST_READERS = {
  "package.json": readPackageJson, "pyproject.toml": readPyproject, "requirements.txt": readRequirements,
  "Cargo.toml": readCargo, "go.mod": readGoMod, "composer.json": readComposerJson,
};

function dependencyFormat(relPath) {
  if (!relPath) return null;
  const name = path.posix.basename(relPath);
  if (LOCKFILES.has(name) || Object.hasOwn(MANIFEST_READERS, name)) return name;
  return REQUIREMENTS.test(relPath) ? "requirements.txt" : null;
}

/** Whether the file at `relPath` is a package manifest or a lockfile. */
export const isManifestOrLockfile = (relPath) => dependencyFormat(relPath) !== null;

function dependenciesIn(text, format) {
  const found = new Map();
  if (!text?.trim()) return found;
  MANIFEST_READERS[format](text, (section, name, version) => {
    const key = `${section}\0${name}`;
    const versions = [...(found.get(key)?.versions ?? []), version].sort(byText);
    found.set(key, { section, name, versions });
  });
  return found;
}

const blobId = (bytes) => bytes && createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex").slice(0, 12);

function dependencyChanges(before, after, format) {
  const manifest = (after ?? before).path;
  const oldBytes = before?.read() ?? null;
  const newBytes = after?.read() ?? null;
  if (before?.path === after?.path && oldBytes.equals(newBytes)) return [];
  const wholeFile = (change, section) => [
    { manifest, name: path.posix.basename(manifest), change, before: blobId(oldBytes), after: blobId(newBytes), section },
  ];
  if (LOCKFILES.has(format)) return wholeFile("lockfile", "lockfile");

  let old;
  let current;
  try {
    old = dependenciesIn(oldBytes?.toString(), format);
    current = dependenciesIn(newBytes?.toString(), format);
  } catch {
    return wholeFile("changed", "unreadable");
  }
  return [...new Set([...old.keys(), ...current.keys()])].sort(byText).flatMap((key) => {
    const was = old.get(key)?.versions.join(" | ") ?? null;
    const is = current.get(key)?.versions.join(" | ") ?? null;
    if (was === is) return [];
    const { section, name } = current.get(key) ?? old.get(key);
    const change = was === null ? "added" : is === null ? "removed" : "changed";
    return [{ manifest, name, change, before: was, after: is, section }];
  });
}

/** The matches of `pattern` in `withStrings` at the places where `code` has one of the words that start it. */
const matchesAtWords = (words, code, pattern, withStrings) => [...code.matchAll(words)].flatMap(({ index }) => {
  pattern.lastIndex = index;
  const found = pattern.exec(withStrings);
  return found ? [found] : [];
});

const SCRIPT_MODULE_WORD = /(?<![\w$.#])(?:import|export)\b/g;
const SCRIPT_MODULE_STATEMENT = /(?:import\b(?!\s*[.(])|export\b(?=\s*(?:type\s*)?[*{]))([^;"'`()=]*?)(?:\bfrom\s*|(?<=\bimport\s*))(["'])([^"'\n]*)\2/dy;
const SCRIPT_LOADER = /(?<![\w$#]|(?<!\.\.)\.|\btypeof\s+)(?:require|import|process\.getBuiltinModule)\s*\(/g;
const SCRIPT_MODULE_CALL = /([\w.]+)\s*\(\s*(["'`])([^"'`\n$]*)\2\s*[,)](\s*\.\s*[A-Z])?/dy;
const TYPE_ONLY_CLAUSE = /^\s*(?:type(?:\s+[\w$]|\s*[{*])|\{\s*(?:type\s[^,{}]*(?:,\s*|(?=\})))+\}\s*$)/;

const MEMBER_READ = /\s*(?:\??\.\s*([\w$]*)|\[)/y;
const DESTRUCTURED_INTO = /(?<=\{((?:[^{}]|\{[^{}]*\})*)\}\s*=\s*)/y;
const ENV_KEY = /(?:^|,)\s*env\s*(?=[,:=]|$)/;

function readsEnvOfRequire(code, { 0: call, index }) {
  if (!call.endsWith(")")) return false;
  MEMBER_READ.lastIndex = index + call.length;
  const member = MEMBER_READ.exec(code);
  if (member) return member[1] === "env";
  DESTRUCTURED_INTO.lastIndex = index;
  const keys = DESTRUCTURED_INTO.exec(code)?.[1].replace(/\{[^{}]*\}/g, "");
  return ENV_KEY.test(keys ?? "");
}

function scriptImports(code, withStrings) {
  const nameOf = (specifier) => specifier.replace(/^(?:node|bun):/, "");
  const statements = matchesAtWords(SCRIPT_MODULE_WORD, code, SCRIPT_MODULE_STATEMENT, withStrings)
    .filter((found) => !TYPE_ONLY_CLAUSE.test(found[1]))
    .map((found) => ({
      name: nameOf(found[3]), at: found.indices[3][0], shown: found[3],
      members: /\benv\b/.test(found[1]) ? [{ name: `${nameOf(found[3])}.env`, at: found.indices[3][0], shown: found[3] }] : [],
    }));
  const calls = matchesAtWords(SCRIPT_LOADER, code, SCRIPT_MODULE_CALL, withStrings)
    .filter(({ 1: loader, 4: exportedType }) => loader !== "import" || !exportedType)
    .map((found) => {
      const name = nameOf(found[3]);
      const at = found.indices[3][0];
      const readsEnv = found[1] === "require" && readsEnvOfRequire(code, found);
      return { name, at, shown: found[3], members: readsEnv ? [{ name: `${name}.env`, at, shown: found[3] }] : [] };
    });
  return [...statements, ...calls];
}

const PYTHON_IMPORT = /(?:^|[;:])[^\S\n]*import[^\S\n]+((?:\\\r?\n|[^;\n])+)/dgm;
const PYTHON_FROM = /(?:^|[;:])[^\S\n]*from[^\S\n]+((?!\.)[\w.]+)\s+import\b[^\S\n]*(\([^)]*\)|(?:\\\r?\n|[^;\n])+)/dgm;
const PYTHON_IMPORTED = /([\w.]+|\*)(?:\s+as\s+\w+)?/g;

function pythonImports(code) {
  const namesIn = (found, group) => [...found[group].matchAll(PYTHON_IMPORTED)].map(({ 1: name, index }) => ({ name, at: found.indices[group][0] + index }));
  return [
    ...[...code.matchAll(PYTHON_IMPORT)].flatMap((found) => namesIn(found, 1)),
    ...[...code.matchAll(PYTHON_FROM)].map((found) => ({
      name: found[1], at: found.indices[1][0], members: namesIn(found, 2).map(({ name, at }) => ({ name: `${found[1]}.${name}`, at })),
    })),
  ];
}

const GO_IMPORT_WORD = /(?<!\w)import\b/g;
const GO_IMPORT = /import\s*(?:\([^)]*\)|(?:[\w.]+\s*)?(?:"[^"\n]*"|`[^`]*`))/y;
const GO_IMPORT_PATH = /(["`])([^"`\n]+)\1/g;

const goImports = (code, withStrings) => matchesAtWords(GO_IMPORT_WORD, code, GO_IMPORT, withStrings).flatMap(({ 0: statement, index }) =>
  [...statement.matchAll(GO_IMPORT_PATH)].map((found) => ({ name: found[2], at: index + found.index + 1 })));

const USE_TOKEN = /::|\\|[{},]|\bas\s+\w+|\*|\w+/g;

function usedNames(list, offset) {
  const names = [];
  const prefixes = [""];
  let name = "";
  let at = -1;
  const finish = () => {
    if (at >= 0) names.push({ name: name.replace(/^(?:::|\\)|::$/g, ""), at });
    name = prefixes.at(-1);
    at = -1;
  };
  for (const { 0: token, index } of list.matchAll(USE_TOKEN)) {
    if (token === "{") {
      prefixes.push(name);
      at = -1;
    } else if (token === "}") {
      finish();
      if (prefixes.length > 1) prefixes.pop();
    } else if (token === ",") finish();
    else if (!/^as\s/.test(token)) {
      const isOwnModule = token === "self" && name.endsWith("::");
      if (!isOwnModule) name += token;
      if (/^[\w*]/.test(token)) at = offset + index;
    }
  }
  finish();
  return names;
}

const PHP_USE = /(?<![\w$\\>:])use\s+(?:(?:function|const)\s+)?([\w\\][^;()]*);/dgi;
const RUST_USE = /(?<![\w#])(?:use\s+([^;<]*)|extern\s+crate\s+(\w+)[^;]*);/dg;

const phpImports = (code) => [...code.matchAll(PHP_USE)].flatMap((found) => usedNames(found[1], found.indices[1][0]));
const rustImports = (code) => [...code.matchAll(RUST_USE)].flatMap((found) => {
  const group = found[1] === undefined ? 2 : 1;
  return usedNames(found[group], found.indices[group][0]);
});
const withoutRustUses = (code) => code.replace(RUST_USE, (statement) => statement.replace(/[^\n\r]/g, " "));

const either = (...names) => `(?:${names.join("|")})`;
const named = (after, ...names) => new RegExp(`^${either(...names)}(?:${after}|$)`);
const calls = (...patterns) => new RegExp(patterns.join("|"), "g");

const scriptModules = (...names) => named("/", ...names);
const pythonModules = (...names) => named("\\.", ...names);
const exactly = (...names) => new RegExp(`^${either(...names)}$`);
const rustPaths = (...names) => named("::", ...names);
const phpNames = (...names) => new RegExp(`^${either(...names)}(?:\\\\|$)`, "i");

const SCRIPT_BARE = String.raw`(?<![\w$#]|(?<!\.\.)\.|\bfunction\s+|\bfunction\s*\*\s*)(?:(?:globalThis|window|self|global)\s*\??\.\s*)?`;
const SCRIPT_ANY = String.raw`(?<![\w$#]|\bfunction\s+|\bfunction\s*\*\s*)`;
const SCRIPT_CALL = String.raw`\s*(?:\?\.\s*)?\(`;
const SCRIPT_DOT = String.raw`\s*\??\.\s*`;
const SCRIPT_FILE_NAMES = ["appendFile", "copyFile", "lstat", "mkdir", "mkdtemp", "opendir", "readFile", "readdir", "readlink", "realpath", "rmdir", "symlink", "unlink", "utimes", "writeFile"];
const SCRIPT_SYNC_NAMES = ["access", "chmod", "chown", "close", "cp", "exists", "fstat", "fsync", "link", "open", "read", "rename", "rm", "stat", "statfs", "truncate", "write"];

const SCRIPT = {
  imports: scriptImports,
  modules: {
    fs: scriptModules("fs", "fs-extra", "graceful-fs", "chokidar", "glob", "globby", "fast-glob", "rimraf", "mkdirp"),
    net: scriptModules("http", "https", "http2", "net", "tls", "dgram", "dns", "axios", "got", "ky", "node-fetch", "cross-fetch", "undici", "ws", "superagent", "request", "socket\\.io-client"),
    clock: scriptModules("timers", "perf_hooks"),
    env: new RegExp(`${scriptModules("dotenv", "dotenv-flow").source}|^process\\.env$`),
    process: scriptModules("child_process", "cluster", "execa", "cross-spawn", "shelljs", "node-pty", "zx"),
    db: scriptModules("sqlite", "sqlite3", "better-sqlite3", "pg", "pg-promise", "postgres", "mysql", "mysql2", "mongodb", "mongoose", "redis", "ioredis", "knex", "kysely", "sequelize", "typeorm", "drizzle-orm", "mssql", "oracledb", "duckdb", "lmdb", "@prisma/client", "@libsql/client", "@neondatabase/serverless", "@planetscale/database", "@supabase/supabase-js", "@aws-sdk/client-dynamodb"),
  },
  calls: {
    fs: calls(
      String.raw`${SCRIPT_BARE}(?:fs|fsp|fsPromises)${SCRIPT_DOT}\w+`,
      `${SCRIPT_ANY}${either(...SCRIPT_FILE_NAMES, ...[...SCRIPT_FILE_NAMES, ...SCRIPT_SYNC_NAMES].map((name) => `${name}Sync`), "createReadStream", "createWriteStream", "watchFile")}${SCRIPT_CALL}`,
      String.raw`${SCRIPT_BARE}Deno${SCRIPT_DOT}(?:readTextFile|writeTextFile|${SCRIPT_FILE_NAMES.join("|")}|readDir|open|remove|stat)(?:Sync)?${SCRIPT_CALL}`,
      String.raw`${SCRIPT_BARE}Bun${SCRIPT_DOT}(?:file|write)${SCRIPT_CALL}`,
    ),
    net: calls(
      `${SCRIPT_BARE}fetch${SCRIPT_CALL}`,
      String.raw`(?<![\w$#]|(?<!\.\.)\.)(?:globalThis|window|self|global)${SCRIPT_DOT}fetch\b`,
      String.raw`${SCRIPT_BARE}axios(?:${SCRIPT_DOT}\w+)?${SCRIPT_CALL}`,
      String.raw`${SCRIPT_BARE}https?${SCRIPT_DOT}(?:get|request|createServer)${SCRIPT_CALL}`,
      String.raw`${SCRIPT_BARE}net${SCRIPT_DOT}(?:connect|createConnection|createServer)${SCRIPT_CALL}`,
      String.raw`\bnew\s+(?:WebSocket|EventSource|XMLHttpRequest)\b`,
      String.raw`${SCRIPT_BARE}navigator${SCRIPT_DOT}sendBeacon${SCRIPT_CALL}`,
      String.raw`${SCRIPT_BARE}(?:Deno${SCRIPT_DOT}(?:connect|listen|serve)|Bun${SCRIPT_DOT}(?:connect|listen|serve))${SCRIPT_CALL}`,
    ),
    clock: calls(
      String.raw`${SCRIPT_BARE}(?:Date${SCRIPT_DOT}now|performance${SCRIPT_DOT}now|process${SCRIPT_DOT}(?:hrtime|uptime)|Temporal${SCRIPT_DOT}Now)\b`,
      String.raw`\bnew\s+Date\s*\(\s*\)`,
      String.raw`\bnew\s+Date\b(?!\s*[(.\w$])`,
      `${SCRIPT_BARE}(?:setTimeout|setInterval|setImmediate)${SCRIPT_CALL}`,
    ),
    env: calls(
      String.raw`${SCRIPT_BARE}(?:process|Deno|Bun)${SCRIPT_DOT}env\b`,
      String.raw`\bimport\s*\.\s*meta\s*\.\s*env\b`,
    ),
    process: calls(
      `${SCRIPT_BARE}(?:spawn|fork|exec)${SCRIPT_CALL}`,
      `${SCRIPT_ANY}(?:spawnSync|execSync|execFile|execFileSync)${SCRIPT_CALL}`,
      String.raw`${SCRIPT_BARE}(?:child_process|childProcess|cp)${SCRIPT_DOT}\w+`,
      String.raw`${SCRIPT_BARE}(?:process${SCRIPT_DOT}kill|Bun${SCRIPT_DOT}spawn(?:Sync)?)${SCRIPT_CALL}`,
      String.raw`\bnew\s+Deno${SCRIPT_DOT}Command\b`,
    ),
    db: calls(
      String.raw`\bnew\s+(?:DatabaseSync|PrismaClient|MongoClient|Sequelize|Redis|IORedis)\b`,
      String.raw`${SCRIPT_BARE}(?:mongoose${SCRIPT_DOT}connect|mysql${SCRIPT_DOT}create(?:Connection|Pool))${SCRIPT_CALL}`,
      String.raw`${SCRIPT_BARE}indexedDB\b`,
    ),
  },
  isDefinition: isScriptMethod,
};

const PYTHON_OS_FILES = ["access", "chmod", "chown", "link", "listdir", "lstat", "makedirs", "mkdir", "open", "readlink", "remove", "removedirs", "rename", "renames", "replace", "rmdir", "scandir", "stat", "symlink", "truncate", "unlink", "utime", "walk"];
const PYTHON_OS_PATHS = ["exists", "getatime", "getctime", "getmtime", "getsize", "isdir", "isfile", "islink", "ismount", "lexists", "realpath", "samefile"];
const PYTHON_OS_ENV = ["environb?", "getenvb?", "putenv", "unsetenv"];
const PYTHON_OS_PROCESS = ["system", "popen", "exec[lv]p?e?", "spawn[lv]p?e?", "posix_spawnp?", "fork", "forkpty", "kill", "killpg", "startfile"];
const PYTHON_BARE = String.raw`(?<![\w.]|\bdef\s+)`;

const PYTHON = {
  imports: pythonImports,
  modules: {
    fs: pythonModules("shutil", "tempfile", "glob", "fileinput", "pathlib", "aiofiles", `os\\.${either(...PYTHON_OS_FILES)}`, `os\\.path\\.${either(...PYTHON_OS_PATHS)}`),
    net: pythonModules("socket", "socketserver", "ssl", "http\\.client", "http\\.server", "urllib\\.request", "urllib3", "requests", "httpx", "aiohttp", "ftplib", "smtplib", "imaplib", "poplib", "telnetlib", "xmlrpc", "websockets", "websocket", "paramiko", "grpc"),
    clock: pythonModules("time", "sched"),
    env: pythonModules("dotenv", `os\\.${either(...PYTHON_OS_ENV)}`),
    process: pythonModules("subprocess", "multiprocessing", "pexpect", "pty", `os\\.${either(...PYTHON_OS_PROCESS)}`),
    db: pythonModules("sqlite3", "aiosqlite", "psycopg", "psycopg2", "asyncpg", "pymysql", "MySQLdb", "mysql", "sqlalchemy", "pymongo", "motor", "redis", "peewee", "duckdb", "cassandra", "django\\.db"),
  },
  calls: {
    fs: calls(
      String.raw`${PYTHON_BARE}open\s*\(`,
      String.raw`${PYTHON_BARE}os\.${either(...PYTHON_OS_FILES)}\b`,
      String.raw`${PYTHON_BARE}os\.path\.${either(...PYTHON_OS_PATHS)}\b`,
      String.raw`${PYTHON_BARE}(?:shutil|tempfile|glob)\.\w+\s*\(`,
      String.raw`\.(?:read_text|write_text|read_bytes|write_bytes|iterdir)\s*\(`,
    ),
    net: calls(
      String.raw`${PYTHON_BARE}(?:requests|httpx)\.(?:get|post|put|patch|delete|head|options|request|stream|Session|Client|AsyncClient)\b`,
      String.raw`${PYTHON_BARE}aiohttp\.(?:ClientSession|request)\b`,
      String.raw`${PYTHON_BARE}(?:urllib\.request\.\w+|urlopen\s*\()`,
      String.raw`${PYTHON_BARE}socket\.(?:socket|create_connection|create_server|getaddrinfo|gethostbyname)\b`,
      String.raw`${PYTHON_BARE}http\.(?:client|server)\.\w+`,
    ),
    clock: calls(
      String.raw`${PYTHON_BARE}time\.(?:time|time_ns|monotonic|monotonic_ns|perf_counter|perf_counter_ns|process_time|sleep|localtime|gmtime)\b`,
      String.raw`(?<!\w)(?:datetime|date)\.(?:now|utcnow|today)\b`,
      String.raw`${PYTHON_BARE}asyncio\.sleep\b`,
    ),
    env: calls(String.raw`${PYTHON_BARE}os\.${either(...PYTHON_OS_ENV)}\b`),
    process: calls(
      String.raw`${PYTHON_BARE}os\.${either(...PYTHON_OS_PROCESS)}\b`,
      String.raw`${PYTHON_BARE}subprocess\.\w+`,
      String.raw`${PYTHON_BARE}multiprocessing\.(?:Process|Pool)\b`,
      String.raw`${PYTHON_BARE}asyncio\.create_subprocess_(?:exec|shell)\b`,
    ),
    db: calls(
      String.raw`${PYTHON_BARE}(?:sqlite3|aiosqlite|psycopg2?|asyncpg|pymysql|MySQLdb|duckdb)\.(?:connect|create_pool)\b`,
      String.raw`${PYTHON_BARE}(?:sqlalchemy\.)?create(?:_async)?_engine\s*\(`,
      String.raw`${PYTHON_BARE}(?:pymongo\.)?MongoClient\s*\(`,
    ),
  },
};

const goPackages = (standard, thirdParty = []) => new RegExp([exactly(...standard), ...(thirdParty.length ? [named("/", ...thirdParty)] : [])].map(({ source }) => source).join("|"));
const goNames = (pkg, ...names) => String.raw`(?<![\w.])${pkg}\.${either(...names)}\b`;

const GO = {
  imports: goImports,
  modules: {
    fs: goPackages(["io/ioutil"], ["github.com/fsnotify/fsnotify", "github.com/spf13/afero"]),
    net: goPackages(["net", "net/http", "net/http/httputil", "net/rpc", "net/rpc/jsonrpc", "net/smtp", "crypto/tls"], ["golang.org/x/net", "github.com/gorilla/websocket", "github.com/go-resty/resty", "google.golang.org/grpc"]),
    clock: goPackages([]),
    env: goPackages([], ["github.com/joho/godotenv", "github.com/caarlos0/env", "github.com/kelseyhightower/envconfig"]),
    process: goPackages(["os/exec", "os/signal"]),
    db: goPackages(["database/sql"], ["gorm.io", "github.com/jackc/pgx", "github.com/lib/pq", "github.com/go-sql-driver/mysql", "github.com/mattn/go-sqlite3", "github.com/redis/go-redis", "github.com/go-redis/redis", "github.com/jmoiron/sqlx", "go.mongodb.org/mongo-driver", "modernc.org/sqlite", "go.etcd.io/bbolt"]),
  },
  calls: {
    fs: calls(
      goNames("os", "Chmod", "Chown", "Chtimes", "CopyFS", "Create", "CreateTemp", "DirFS", "Link", "Lstat", "Mkdir", "MkdirAll", "MkdirTemp", "Open", "OpenFile", "OpenRoot", "ReadDir", "ReadFile", "Readlink", "Remove", "RemoveAll", "Rename", "Stat", "Symlink", "Truncate", "WriteFile"),
      goNames("ioutil", "ReadAll", "ReadDir", "ReadFile", "TempDir", "TempFile", "WriteFile"),
      goNames("filepath", "EvalSymlinks", "Glob", "Walk", "WalkDir"),
    ),
    net: calls(
      goNames("http", "DefaultClient", "Get", "Head", "ListenAndServe", "ListenAndServeTLS", "Post", "PostForm", "Serve"),
      goNames("net", "Dial\\w*", "Listen\\w*", "Lookup\\w*"),
      goNames("tls", "Dial\\w*", "Listen"),
    ),
    clock: calls(goNames("time", "After", "AfterFunc", "NewTicker", "NewTimer", "Now", "Since", "Sleep", "Tick", "Until")),
    env: calls(goNames("os", "Clearenv", "Environ", "ExpandEnv", "Getenv", "LookupEnv", "Setenv", "Unsetenv")),
    process: calls(
      goNames("exec", "Command", "CommandContext", "LookPath"),
      goNames("os", "FindProcess", "StartProcess"),
      goNames("syscall", "Exec", "ForkExec", "Kill"),
    ),
    db: calls(goNames("sql", "Open", "OpenDB"), goNames("gorm", "Open"), goNames("sqlx", "Connect", "MustConnect", "Open")),
  },
};

const PHP_FUNCTION = String.raw`(?<![\w$\\]|->|::|\bfunction\s+&?|\bnew\s+)\\?`;
const phpCalls = (...patterns) => new RegExp(patterns.join("|"), "gi");
const phpFunctions = (...names) => String.raw`${PHP_FUNCTION}${either(...names)}\s*\(`;
const phpStatics = (...names) => String.raw`(?<![\w$])${either(...names)}::\w+`;
const phpNew = (...names) => String.raw`\bnew\s+\\?${either(...names)}\b(?!\\)`;

const PHP = {
  imports: phpImports,
  modules: {
    fs: phpNames("SplFileObject", "Symfony\\\\Component\\\\Filesystem", "Symfony\\\\Component\\\\Finder", "Illuminate\\\\Support\\\\Facades\\\\(?:File|Storage)", "Illuminate\\\\Filesystem", "League\\\\Flysystem"),
    net: phpNames("GuzzleHttp(?!\\\\Psr7)", "Symfony\\\\(?:Component|Contracts)\\\\HttpClient", "Illuminate\\\\Support\\\\Facades\\\\Http", "Psr\\\\Http\\\\Client", "React\\\\(?:Http|Socket)"),
    clock: phpNames("Symfony\\\\Component\\\\Clock"),
    env: phpNames("Dotenv", "Symfony\\\\Component\\\\Dotenv", "Illuminate\\\\Support\\\\Env"),
    process: phpNames("Symfony\\\\Component\\\\Process", "Illuminate\\\\Support\\\\Facades\\\\Process"),
    db: phpNames("PDO", "mysqli", "SQLite3", "Redis", "Predis", "MongoDB", "Doctrine\\\\DBAL", "Doctrine\\\\ORM(?!\\\\Mapping)", "Illuminate\\\\Database", "Illuminate\\\\Support\\\\Facades\\\\(?:DB|Redis)"),
  },
  calls: {
    fs: phpCalls(
      phpFunctions("chmod", "chown", "copy", "disk_free_space", "fgetcsv", "fgets", "file", "file_exists", "file_get_contents", "file_put_contents", "filemtime", "filesize", "fopen", "fputcsv", "fputs", "fread", "fwrite", "glob", "is_dir", "is_file", "is_link", "is_readable", "is_writable", "mkdir", "move_uploaded_file", "opendir", "parse_ini_file", "readdir", "readfile", "realpath", "rename", "rmdir", "scandir", "stat", "symlink", "tempnam", "tmpfile", "touch", "unlink"),
      phpNew("SplFileObject", "SplFileInfo", "DirectoryIterator", "RecursiveDirectoryIterator"),
      phpStatics("Storage"),
    ),
    net: phpCalls(
      phpFunctions("curl_exec", "curl_init", "curl_multi_exec", "dns_get_record", "fsockopen", "get_headers", "gethostbyname", "mail", "pfsockopen", "socket_connect", "socket_create", "stream_socket_client", "stream_socket_server"),
      phpNew("GuzzleHttp\\\\Client", "SoapClient"),
      phpStatics("Http"),
    ),
    clock: phpCalls(
      phpFunctions("hrtime", "microtime", "now", "sleep", "time", "time_nanosleep", "usleep"),
      String.raw`${PHP_FUNCTION}(?:date|gmdate|getdate|localtime)(?=\s*\([^,()]*\))`,
      String.raw`\bnew\s+\\?DateTime(?:Immutable)?\s*\(\s*\)`,
      String.raw`\bnew\s+\\?DateTime(?:Immutable)?\b(?!\s*[(\\])`,
      String.raw`(?<![\w$])(?:Carbon|CarbonImmutable)::(?:now|today|tomorrow|yesterday)\b`,
    ),
    env: phpCalls(phpFunctions("env", "getenv", "putenv"), String.raw`\$_ENV\b`),
    process: phpCalls(
      phpFunctions("exec", "passthru", "pcntl_exec", "pcntl_fork", "popen", "posix_kill", "proc_open", "shell_exec", "system"),
      phpNew("Process"),
      phpStatics("Process"),
    ),
    db: phpCalls(
      phpFunctions("mysqli_\\w+", "pg_\\w+", "sqlite_\\w+"),
      phpNew("PDO", "mysqli", "SQLite3", "Redis"),
      phpStatics("DB"),
    ),
  },
};

const RUST_PATH = String.raw`(?<![\w:])(?:(?:std|tokio|async_std)::)?`;
const rustNames = (...paths) => String.raw`${RUST_PATH}${either(...paths)}\b`;

const RUST = {
  imports: rustImports,
  expressions: withoutRustUses,
  modules: {
    fs: rustPaths("(?:std|tokio|async_std)::fs", "std::os::unix::fs", "fs_err", "walkdir", "tempfile", "glob"),
    net: rustPaths("(?:std|tokio|async_std)::net(?!::(?:Ip|SocketAddr))", "reqwest", "hyper", "ureq", "tonic", "tungstenite", "tokio_tungstenite"),
    clock: rustPaths("std::time::(?:Instant|SystemTime|\\*)", "tokio::time", "chrono::(?:Utc|Local)", "std::thread::sleep"),
    env: rustPaths("std::env", "dotenv", "dotenvy", "envy"),
    process: rustPaths("(?:std|tokio|async_std)::process(?!::(?:ExitCode|Termination|exit))", "duct"),
    db: rustPaths("rusqlite", "sqlx", "diesel", "postgres", "tokio_postgres", "mysql", "mongodb", "redis", "sea_orm", "sled", "rocksdb"),
  },
  calls: {
    fs: calls(rustNames("fs::\\w+", "(?:fs::)?File::(?:open|create|create_new|options)", "(?:fs::)?OpenOptions::new")),
    net: calls(rustNames("(?:net::)?(?:TcpStream|UnixStream)::connect\\w*", "(?:net::)?(?:TcpListener|UdpSocket|UnixListener)::bind", "reqwest::\\w+", "ureq::\\w+")),
    clock: calls(rustNames("(?:time::)?(?:Instant|SystemTime)::now", "(?:chrono::)?(?:Utc|Local)::now", "thread::sleep", "time::(?:sleep|interval|timeout)")),
    env: calls(rustNames("env::(?:args|args_os|current_dir|current_exe|home_dir|remove_var|set_current_dir|set_var|temp_dir|var|var_os|vars|vars_os)")),
    process: calls(rustNames("(?:process::)?Command::new", "process::(?:Child|Stdio)")),
    db: calls(rustNames("(?:rusqlite::)?Connection::open\\w*", "(?:sqlx::)?(?:PgPool|MySqlPool|SqlitePool)::connect\\w*", "sqlx::\\w+", "rusqlite::\\w+", "diesel::\\w+", "(?:redis|postgres|mongodb)::Client::\\w+")),
  },
};

const LANGUAGE_EFFECTS = { javascript: SCRIPT, typescript: SCRIPT, python: PYTHON, go: GO, php: PHP, rust: RUST };

const SCRIPT_MEMBERS_BEFORE = /(?<![\w$.])class(?:\s+[\w$]|\s*$)|(?:[=(,:[?&|]|\b(?:return|default))\s*$/;

/** Whether the innermost `{` around the place `at` opens a class or an object and not a block. */
function isAmongMembers(code, at) {
  let depth = 1;
  let open = at;
  while (open > 0 && depth > 0) {
    open--;
    if (code[open] === "}") depth++;
    else if (code[open] === "{") depth--;
  }
  return depth === 0 && SCRIPT_MEMBERS_BEFORE.test(/[^;{}]*$/.exec(code.slice(0, open))[0]);
}

const SCRIPT_MEMBER_START = /(?:^|[{};,]|\b(?:abstract|async|declare|get|override|private|protected|public|set|static))\s*\*?\s*$/;

function isScriptMethod(code, { 0: text, index }) {
  if (!/^[\w$]+\s*\($/.test(text)) return false;
  let depth = 1;
  let at = index + text.length;
  for (; at < code.length && depth > 0; at++) {
    if (code[at] === "(") depth++;
    else if (code[at] === ")") depth--;
  }
  const [, gap, next] = /^(\s*)(\S?)/.exec(code.slice(at));
  if (next === "{") return !gap.includes("\n") || isAmongMembers(code, index);
  return next === ":" && SCRIPT_MEMBER_START.test(code.slice(0, index));
}

/** `text` with one ASCII character for each of its UTF-8 bytes, so that an index into the result is a byte offset. */
const byteIndexed = (text) => text.replace(/\P{ASCII}/gu, (char) => (/\s/.test(char) ? " " : "_").repeat(Buffer.byteLength(char)));

function capabilitiesIn(text, language) {
  const { imports, modules, calls: callPatterns, expressions = (code) => code, isDefinition = () => false } = LANGUAGE_EFFECTS[language];
  const code = byteIndexed(maskNonCode(text, language));
  const withStrings = byteIndexed(maskCommentsAndTypes(text, language));
  const kindOf = (name) => CODE_KINDS.find((kind) => modules[kind].test(name));

  const imported = imports(code, withStrings).flatMap(({ members = [], ...whole }) => (kindOf(whole.name) ? [whole] : members)).flatMap(({ name, at, shown = name }) => {
    const kind = kindOf(name);
    return kind ? [{ kind, start: at, lineOffsets: [0], match: shown }] : [];
  });
  const scanned = expressions(code);
  const called = CODE_KINDS.flatMap((kind) => [...scanned.matchAll(callPatterns[kind])]
    .map((found) => ({ found, start: found.index, end: found.index + found[0].length }))
    .filter(({ found, start, end }) => withStrings.slice(start, end) === found[0] && !isDefinition(code, found))
    .map(({ found, start }) => ({
      kind, start, match: found[0].replace(/\s+/g, " "),
      lineOffsets: found[0].split("\n").flatMap((part, offset) => (part.trim() ? [offset] : [])),
    })));
  return [...imported, ...called].sort((left, right) => left.start - right.start);
}

function effectsOnLines(file, text, language, changedRanges) {
  const isChanged = (line) => changedRanges.some(({ first, count }) => line >= first && line < first + count);
  const starts = [0, ...[...byteIndexed(text).matchAll(/\n/g)].map(({ index }) => index + 1)];
  const lineAt = (offset) => {
    let low = 0;
    let high = starts.length;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (starts[middle] <= offset) low = middle;
      else high = middle;
    }
    return low + 1;
  };
  const found = new Map();
  for (const { kind, start, lineOffsets, match } of capabilitiesIn(text, language)) {
    const firstLine = lineAt(start);
    const line = lineOffsets.map((offset) => firstLine + offset).find(isChanged);
    const key = `${line} ${kind}`;
    if (line !== undefined && !found.has(key)) found.set(key, { kind, file, line, match });
  }
  return [...found.values()].sort((left, right) => left.line - right.line || CODE_KINDS.indexOf(left.kind) - CODE_KINDS.indexOf(right.kind));
}

/** Runs git in `repo` alone: a `GIT_` variable of the caller could name another repository or other diff settings. */
function gitIn(repo, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const ran = spawnSync("git", ["-C", repo, ...args], { env, maxBuffer: 1024 ** 3 });
  if (ran.error) throw new Error(`git ${args[0]}: ${ran.error.message}`);
  if (ran.status !== 0) throw new Error(`git ${args.join(" ")} exited ${ran.status ?? ran.signal}: ${ran.stderr.toString().trim()}`);
  return ran.stdout;
}

const DIFF = ["diff", "--no-color", "--no-ext-diff", "--unified=0"];
// Without these, a git configuration or attribute can change the format that `changedFiles` reads.
const DIFF_FORMAT = [
  "--inter-hunk-context=0", "--no-textconv", "--text", "--submodule=short", "--src-prefix=a/", "--dst-prefix=b/",
  "--no-relative", "--find-renames", "-O/dev/null",
];

const QUOTED_PART = /\\(?:([0-7]{3})|(.))|[^\\]+/gs;
const QUOTED_ESCAPES = { a: "\x07", b: "\b", t: "\t", n: "\n", v: "\v", f: "\f", r: "\r" };

/** The path that git shows as `shown`: in quotes, with C escapes, when it holds a special or a non-ASCII character. */
function pathOf(shown) {
  if (!shown.startsWith('"')) return shown;
  const parts = [...shown.slice(1, -1).matchAll(QUOTED_PART)].map(([plain, octal, escaped]) =>
    octal ? Buffer.of(Number.parseInt(octal, 8)) : Buffer.from(escaped ? QUOTED_ESCAPES[escaped] ?? escaped : plain));
  return Buffer.concat(parts).toString();
}

const FILE_START = "diff --git ";
const DIFF_FIELD = /^(rename from|rename to|deleted file mode|new file mode|new mode|index|@@) (.*)$/s;
const READ_DIFF_FIELD = {
  "rename from": (file, shown) => { file.oldPath = pathOf(shown); },
  "rename to": (file, shown) => { file.newPath = pathOf(shown); },
  "deleted file mode": (file) => { file.newPath = null; },
  "new file mode": (file, mode) => { Object.assign(file, { oldPath: null, mode }); },
  "new mode": (file, mode) => { file.mode = mode; },
  index: (file, idsAndMode) => { file.mode = idsAndMode.split(" ")[1] ?? file.mode; },
  "@@": (file, hunk) => {
    const [, first, count = "1"] = /\+(\d+)(?:,(\d+))?/.exec(hunk);
    file.changedRanges.push({ first: Number(first), count: Number(count) });
  },
};

/** The files of the range diff. The line that starts one names it twice, as `a/<path> b/<path>`, unless it was renamed. */
function changedFiles(repo, base, head) {
  const files = [];
  for (const line of gitIn(repo, [...DIFF, ...DIFF_FORMAT, `${base}..${head}`]).toString().split("\n")) {
    if (line.startsWith(FILE_START)) {
      const names = line.slice(FILE_START.length);
      const name = pathOf(names.slice(0, names.length / 2)).slice("a/".length);
      files.push({ oldPath: name, newPath: name, mode: "100644", changedRanges: [] });
    } else {
      const field = DIFF_FIELD.exec(line);
      if (field) READ_DIFF_FIELD[field[1]](files.at(-1), field[2]);
    }
  }
  const side = (commit, file) => (file === null ? null : { path: file, read: () => gitIn(repo, ["show", `${commit}:${file}`]) });
  return files.map(({ oldPath, newPath, mode, changedRanges }) => ({
    before: side(base, oldPath), after: side(head, newPath), isRegular: mode.startsWith("100"), changedRanges,
  }));
}

function dependencyChangesOf({ before, after }) {
  const was = dependencyFormat(before?.path);
  const is = dependencyFormat(after?.path);
  if (was && was === is) return dependencyChanges(before, after, is);
  return [...(was ? dependencyChanges(before, null, was) : []), ...(is ? dependencyChanges(null, after, is) : [])];
}

const NO_PRODUCTION_CODE = /\.(?:mdx?|rst|txt|adoc|d\.[cm]?ts)$/i;

/**
 * What the production code and the package manifests changed in `<base>..<head>` reach. Everything is read from the commits;
 * the worktree is neither read nor written. Throws when git cannot read the commits.
 * @param {object} o
 * @param {string} o.repo a directory of the repository
 * @param {string} o.base
 * @param {string} o.head
 * @param {boolean} [o.mergeBase] compare `head` with the merge base of both commits instead of with `base`
 * @param {string[]} [o.testGlobs] the globs of test files beyond the conventions
 * @param {string[]|null} [o.declaredEffects] the effects a step allows, or null when it declares none of them and nothing is undeclared
 * @returns {{base: string, head: string, files: string[], unscanned_files: string[], effects: object[], new_deps: object[], undeclared: object[], undeclared_deps: object[]}}
 *   `files` are the changed production files that were scanned and `unscanned_files` those in a language that is not read.
 *   An entry of `effects` is `{kind, file, line, match}`, one per line and kind; `undeclared` holds the first of each file and kind.
 *   An entry of `new_deps` is `{manifest, name, change, before, after, section}`; for a lockfile, or a manifest that cannot be
 *   read (section `unreadable`), it stands for the whole file and holds the git blob ids of its contents.
 */
export function scanEffectSurface({ repo, base, head, mergeBase = false, testGlobs = [], declaredEffects = null }) {
  const commit = (ref) => gitIn(repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]).toString().trim();
  const headId = commit(head);
  const baseId = mergeBase ? gitIn(repo, ["merge-base", commit(base), headId]).toString().trim() : commit(base);
  const isTest = testPathMatcher(testGlobs);

  const files = [];
  const unscanned = [];
  const effects = [];
  const newDeps = [];
  const changed = changedFiles(repo, baseId, headId).sort((left, right) => byText((left.after ?? left.before).path, (right.after ?? right.before).path));
  for (const { before, after, isRegular, changedRanges } of changed) {
    newDeps.push(...dependencyChangesOf({ before, after }));
    if (!after || !isRegular || isManifestOrLockfile(after.path) || NO_PRODUCTION_CODE.test(after.path) || isTest(after.path)) continue;
    const language = maskLanguageOf(after.path);
    if (!Object.hasOwn(LANGUAGE_EFFECTS, language ?? "")) {
      unscanned.push(after.path);
      continue;
    }
    files.push(after.path);
    effects.push(...effectsOnLines(after.path, after.read().toString(), language, changedRanges));
  }

  const surface = { base: baseId, head: headId, files, unscanned_files: unscanned, effects, new_deps: newDeps, undeclared: [], undeclared_deps: [] };
  if (!Array.isArray(declaredEffects)) return surface;
  const undeclared = files.flatMap((file) => CODE_KINDS.filter((kind) => !declaredEffects.includes(kind)).flatMap((kind) => {
    const first = effects.find((effect) => effect.file === file && effect.kind === kind);
    return first ? [first] : [];
  }));
  return {
    ...surface,
    undeclared: undeclared.map(({ kind, file, line, match }, index) => ({
      id: `E-${index + 1}`, kind, file, line, match,
      why: `\`${match}\` reaches ${kind}, and the step declares ${declaredEffects.length ? `only ${declaredEffects.join(", ")}` : "no effects"}`,
    })),
    undeclared_deps: declaredEffects.includes("deps") ? [] : newDeps,
  };
}

const inCode = (text) => `\`${text.replace(/[\r\n`]/g, " ")}\``;
const clip = (text) => (text.length > 120 ? `${text.slice(0, 117)}...` : text);

/** One changed dependency as plain text, such as `lodash ^4.17.0 -> ^4.17.21 (dependencies)`. */
export function describeDependency({ name, change, before, after, section }) {
  if (section === "unreadable") return "changed, and its dependencies cannot be read";
  if (change === "lockfile") return `lockfile ${before === null ? "added" : after === null ? "deleted" : "changed"}`;
  const versions = [before, after].filter((version) => version !== null).map(clip).join(" -> ");
  return `${change} ${name} ${versions} (${section})`;
}

const effectsOf = ({ effects }, file, kind) => effects.filter((effect) => effect.file === file && effect.kind === kind);

function fileEffects(surface, file) {
  const kinds = CODE_KINDS.flatMap((kind) => {
    const found = effectsOf(surface, file, kind);
    if (found.length === 0) return [];
    return [`${kind} (line${found.length > 1 ? "s" : ""} ${found.map(({ line }) => line).join(", ")}: ${[...new Set(found.map(({ match }) => inCode(match)))].join(", ")})`];
  });
  return kinds.length ? kinds.join("; ") : "none";
}

/**
 * The effect surface as a section of an attester's or a gate reviewer's prompt.
 * @param {object} surface what `scanEffectSurface` returned, or `{not_measured: reason}`
 * @param {string[]|null} [declaredEffects] the effects the step allows, or null when it names none
 */
export function formatEffectPromptSection(surface, declaredEffects = null) {
  const heading = "## Effect surface (measured by harness)";
  if (surface.not_measured) return `${heading}\nnot measured: ${surface.not_measured}\n`;
  const list = (title, items) => (items.length ? [`${title}:`, ...items.map((item) => `- ${item}`)] : [`${title}: none`]);
  return [
    heading,
    `Declared effects: ${declaredEffects === null ? "not declared (observe-only)" : declaredEffects.join(", ") || "none"}`,
    ...list("Changed production files and the capabilities on their changed lines", surface.files.map((file) => `${inCode(file)}: ${fileEffects(surface, file)}`)),
    ...(surface.unscanned_files.length ? list("Changed files in a language the scan does not read", surface.unscanned_files.map(inCode)) : []),
    ...list("Dependency changes (new_deps)", surface.new_deps.map((dep) => `${inCode(dep.manifest)}: ${describeDependency(dep)}`)),
    "",
  ].join("\n");
}

/**
 * The effect surfaces of a build as the section of its report, one group of bullets per repository.
 * @param {{repo?: string|null, surface: object, verdicts?: {id: string, lane?: string, kind: string, file: string, line?: number, answer?: string|null, reason?: string|null}[]}[]} surfaces
 *   `repo` is the alias that every path of the group carries, and `verdicts` are the answers to the `E-n` flags, where `kind` is the effect
 */
export function formatEffectReportSection(surfaces) {
  const groups = surfaces.map(({ repo = null, surface, verdicts = [] }) => {
    const label = repo ? `${repo}: ` : "";
    const shown = (file) => inCode(label + file);
    const answers = verdicts.map(({ id, lane, kind, file, line, answer, reason }) =>
      `- FLAG ${lane ? `${lane}/` : ""}${id} ${kind} ${shown(line ? `${file}:${line}` : file)}: ${answer ?? "UNANSWERED"}${reason ? ` — ${reason}` : ""}`);
    if (surface.not_measured) return [`- ${label}not measured: ${surface.not_measured}`, ...answers];
    const bullet = (title, items) => `- ${title}: ${items.join(", ") || "none"}`;
    const isPure = (file) => !surface.effects.some((effect) => effect.file === file);
    return [
      bullet("pure changed production files", surface.files.filter(isPure).map(shown)),
      ...CODE_KINDS.flatMap((kind) => {
        const reaching = surface.files.filter((file) => effectsOf(surface, file, kind).length);
        return reaching.length ? [bullet(kind, reaching.map(shown))] : [];
      }),
      ...(surface.unscanned_files.length ? [bullet("not scanned (language not read)", surface.unscanned_files.map(shown))] : []),
      ...(surface.new_deps.length ? surface.new_deps.map((dep) => `- deps: ${shown(dep.manifest)} ${describeDependency(dep)}`) : ["- deps: none"]),
      ...answers,
    ];
  });
  return ["## Effect surface", "", ...groups.flat(), ""].join("\n");
}
