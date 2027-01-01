import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parse } from "acorn";
import { isManifestOrLockfile } from "./effect-surface.mjs";
import { maskCommentsAndTypes, maskLanguageOf, maskNonCode } from "./mutation-rules.mjs";
import { TEST_PATH_RE, globToRe, testPathMatcher } from "./test-paths.mjs";

const { basename, dirname, extname, join } = path.posix;
const sorted = (items) => [...new Set(items)].sort();
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

// Both masks keep byte offsets, so one character per byte makes their indexes agree.
const toBytes = (text) => Buffer.from(text).toString("latin1");
const fromBytes = (text) => Buffer.from(text, "latin1").toString();

/** A call that asks for something which cannot be answered as it stands. */
export class UsageError extends Error {}

const SCRIPT_LANGUAGES = ["javascript", "typescript"];

const VALUE = { kind: "val" };
const CLASS = { kind: "cls" };
const callable = (arity) => ({ kind: "fn", arity });
const boundTo = (ref) => ({ ...VALUE, ref });
const declaration = (name, value) => ({ name, value: value.ref ? VALUE : value });

const FUNCTION_NODES = ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"];

function nodeValue(node) {
  if (FUNCTION_NODES.includes(node?.type)) return callable(node.params.length);
  if (/^Class/.test(node?.type)) return CLASS;
  return node?.type === "Identifier" ? boundTo(node.name) : VALUE;
}

function patternNames(node) {
  switch (node?.type) {
    case "Identifier": return [node.name];
    case "ObjectPattern": return node.properties.flatMap((property) => patternNames(property.value ?? property));
    case "ArrayPattern": return node.elements.flatMap(patternNames);
    case "AssignmentPattern": return patternNames(node.left);
    case "RestElement": return patternNames(node.argument);
    default: return [];
  }
}

function nodeDeclarations(node) {
  if (node.type !== "VariableDeclaration") return node.id ? [declaration(node.id.name, nodeValue(node))] : [];
  return node.declarations.flatMap(({ id, init }) =>
    (id.type === "Identifier" ? [declaration(id.name, nodeValue(init))] : patternNames(id).map((name) => declaration(name, VALUE))));
}

const COMMONJS_TARGET = /^(?:module\s*\.\s*exports|(?:module\s*\.\s*)?exports\s*\.\s*([\w$]+))$/;

function commonJsExports(source, { left, right }) {
  const target = COMMONJS_TARGET.exec(source.slice(left.start, left.end));
  if (!target) return [];
  if (target[1]) return [{ slot: "cjs", name: target[1], value: nodeValue(right) }];
  if (right.type !== "ObjectExpression") return [{ slot: "cjs", name: "default", value: nodeValue(right) }];
  return right.properties.flatMap(({ type, key, value, kind, computed }) => {
    if (type === "SpreadElement") return [{ text: "cjs:star" }];
    return computed ? [] : [{ slot: "cjs", name: key.name ?? String(key.value), value: kind === "init" ? nodeValue(value) : VALUE }];
  });
}

/** The declarations and exports of a script that acorn can parse. Throws for any other. */
function parsedExports(source) {
  const { body } = parse(source, { ecmaVersion: "latest", sourceType: "module", allowReturnOutsideFunction: true });
  const nameOf = (node) => node.name ?? node.value;
  const locals = [];
  const exported = [];
  for (const node of body) {
    const declared = node.declaration ?? node;
    if (/Declaration$/.test(declared.type)) locals.push(...nodeDeclarations(declared));
    if (node.type === "ExportDefaultDeclaration") exported.push({ name: "default", value: nodeValue(node.declaration) });
    else if (node.type === "ExportAllDeclaration") exported.push({ text: node.exported ? `re:${nameOf(node.exported)}:${node.source.value}` : `star:${node.source.value}` });
    else if (node.type === "ExportNamedDeclaration") {
      if (node.declaration) exported.push(...nodeDeclarations(node.declaration));
      for (const { local, exported: as } of node.specifiers) {
        exported.push(node.source ? { text: `re:${nameOf(as)}:${node.source.value}` } : { name: nameOf(as), value: boundTo(local.name) });
      }
    } else if (node.expression?.type === "AssignmentExpression") exported.push(...commonJsExports(source, node.expression));
  }
  return { locals, exported };
}

const NAME = String.raw`[\w$\x80-\xff]+`;
const QUOTED = String.raw`"[^"\n]*"|'[^'\n]*'`;
const TYPE_LIST = String.raw`(?:<[^()]*>\s*)?`;
const WORD = String.raw`(?<![\w$.#\x80-\xff])`;
const sticky = (source) => new RegExp(source, "y");

const GAP = /\s*/y;
const TARGET_GAP = /[\s.]*/y;
const NEXT_WORD = /\s*[\w$]/y;
const NAME_HERE = sticky(NAME);
const FUNCTION_VALUE = sticky(String.raw`(?:async\s+)?function\b\s*\*?\s*(?:${NAME})?\s*${TYPE_LIST}(?=\()`);
const CLASS_VALUE = /class\b/y;
const ONE_NAME_ARROW = sticky(String.raw`(?:async\s+)?${NAME}\s*=>`);
const PARAMETERS = sticky(String.raw`(?:async\s*)?${TYPE_LIST}(?=\()`);
const AFTER_PARAMETERS = /\s*(?::|=>)/y;
const AFTER_WHOLE_VALUE = /\s*(?:[;,)\n]|as\b|satisfies\b)/y;
const WHOLE_NAME = sticky(String.raw`(${NAME})(?![\w$\x80-\xff])(?!\s*(?:[.([\`?*/+\-<=>&|%^!]|in\b|instanceof\b))`);

const FUNCTION_DECLARATION = sticky(String.raw`${WORD}(?:async\s+)?function\s*\*?\s*(${NAME})\s*${TYPE_LIST}(?=\()`);
const CLASS_DECLARATION = sticky(String.raw`${WORD}class\s+(${NAME})`);
const VARIABLES = sticky(String.raw`${WORD}(?:const|let|var)\s+(?!enum\b)`);
const TYPED_VALUE = sticky(String.raw`${WORD}(?:(?:const\s+)?enum|namespace|module)\s+(${NAME})`);

const EXPORT = sticky(String.raw`${WORD}export(?![\w$])\s*(default\b\s*)?(?:(?:declare|abstract)\s+)*`);
const EXPORT_LIST = /(?:type\s*)?(?=\{)/y;
const EXPORT_ALL = sticky(String.raw`(?:type\s*)?\*\s*(?:as\s+(${NAME}|${QUOTED})\s*)?from\s*(${QUOTED})`);
const LISTED = sticky(String.raw`\s*(?:type\s+(?!as\b))?(${NAME}|${QUOTED})(?:\s+as\s+(${NAME}|${QUOTED}))?`);
const LIST_SOURCE = sticky(String.raw`\s*from\s*(${QUOTED})`);
const COMMONJS_EXPORT = sticky(String.raw`${WORD}(?:module\s*\.\s*exports|(?:module\s*\.\s*)?exports\s*\.\s*(${NAME}))\s*=(?![=>])`);
const ACCESSOR = sticky(String.raw`\s*(?:get|set)\s+(${NAME}|${QUOTED})\s*\(`);
const METHOD = sticky(String.raw`\s*(?:async\s+)?\*?\s*(${NAME}|${QUOTED})\s*${TYPE_LIST}(?=\()`);
const KEYED = sticky(String.raw`\s*(${NAME}|${QUOTED})\s*:`);
const STRING_TEXT = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[^]|[^`\\])*`/g;
const COMMENT = /\/\*[^]*?\*\/|\/\/.*/g;

const unquoted = (name) => name.replace(/^["']|["']$/g, "");

/** As `parsedExports`, from the masked text alone: for TypeScript, JSX and a script that does not parse. */
function scannedExports(source, language) {
  const original = toBytes(source);
  const masked = toBytes(maskNonCode(source, language));
  const withStrings = `${toBytes(maskCommentsAndTypes(source, language))}\n`;
  // `maskNonCode` blanks the brackets around a list of types, and the commas in there separate no parameters.
  const withoutStrings = withStrings.replace(STRING_TEXT, (text) => " ".repeat(text.length));
  const code = `${masked.replace(/ /g, (space, at) => (/[<>]/.test(withoutStrings[at]) ? withoutStrings[at] : space))}\n`;
  const take = (pattern, at, text = code) => {
    pattern.lastIndex = at;
    return pattern.exec(text);
  };
  const past = (pattern, at) => at + take(pattern, at)[0].length;

  const isTypeBracket = (at, bracket) => code[at] === bracket && masked[at] === " ";

  /** The places from `from` on that no bracket opened since then surrounds, up to `to` or to the bracket that closes around them. */
  function* outer(from, to = code.length) {
    const open = [];
    for (let at = from; at < to; at++) {
      const char = code[at];
      if (")]}".includes(char)) {
        while (open.at(-1) === "<") open.pop();
        if (open.length === 0) return;
        open.pop();
      } else if (isTypeBracket(at, ">") && open.at(-1) === "<") open.pop();
      else {
        if (open.length === 0) yield at;
        if ("([{".includes(char) || isTypeBracket(at, "<")) open.push(char);
      }
    }
  }
  const outerIndex = (from, to, isWanted) => {
    for (const at of outer(from, to)) if (isWanted(at)) return at;
    return -1;
  };
  const closeOf = (open) => outerIndex(open, code.length, (at) => at > open) - 1;
  const parts = (from, to) => {
    const ends = [...outer(from, to)].filter((at) => code[at] === ",");
    return [...ends, to].map((end, index) => [index ? ends[index - 1] + 1 : from, end]).filter(([start, end]) => withStrings.slice(start, end).trim());
  };
  const callableAt = (open) => callable(parts(open + 1, closeOf(open)).length);

  function valueAt(from) {
    const at = past(GAP, from);
    const fn = take(FUNCTION_VALUE, at);
    if (fn) return callableAt(at + fn[0].length);
    if (take(CLASS_VALUE, at)) return CLASS;
    if (take(ONE_NAME_ARROW, at)) return callable(1);
    const head = take(PARAMETERS, at);
    if (head) {
      const open = at + head[0].length;
      const end = closeOf(open) + 1;
      if (take(AFTER_PARAMETERS, end)) return callableAt(open);
      return open === at && take(AFTER_WHOLE_VALUE, end) ? valueAt(at + 1) : VALUE;
    }
    const name = take(WHOLE_NAME, at, withStrings);
    return name ? boundTo(name[1]) : VALUE;
  }

  function targetNames(from) {
    const at = past(TARGET_GAP, from);
    if (!"{[".includes(code[at])) return [take(NAME_HERE, at)?.[0]].filter(Boolean);
    return parts(at + 1, closeOf(at)).flatMap(([start, end]) => {
      const colon = code[at] === "{" ? outerIndex(start, end, (place) => code[place] === ":") : -1;
      return targetNames(colon < 0 ? start : colon + 1);
    });
  }

  const endsStatement = (from, at) => code[at] === ";" ||
    (code[at] === "\n" && /[\w$)\]}"'`]\s*$/.test(withStrings.slice(from, at)) && take(NEXT_WORD, at) !== null);

  function declarators(from) {
    const end = outerIndex(from, code.length, (at) => endsStatement(from, at));
    return parts(from, end < 0 ? code.length : end).flatMap(([start, stop]) => {
      const names = targetNames(start);
      const isPattern = "{[".includes(code[past(GAP, start)]);
      const equals = outerIndex(start, stop, (at) => code[at] === "=" && code[at + 1] !== ">");
      const value = isPattern || equals < 0 ? VALUE : valueAt(equals + 1);
      return names.map((name) => declaration(name, value));
    });
  }

  function declarationsAt(at) {
    const fn = take(FUNCTION_DECLARATION, at);
    if (fn) return [{ name: fn[1], value: callableAt(at + fn[0].length) }];
    const cls = take(CLASS_DECLARATION, at);
    if (cls) return [{ name: cls[1], value: CLASS }];
    const variables = take(VARIABLES, at);
    if (variables) return declarators(at + variables[0].length);
    const typed = take(TYPED_VALUE, at);
    return typed ? [{ name: typed[1], value: VALUE }] : [];
  }

  function listed(open) {
    const close = closeOf(open);
    const from = take(LIST_SOURCE, close + 1, withStrings);
    return parts(open + 1, close).map(([start]) => {
      const [, local, as = local] = take(LISTED, start, withStrings);
      return from ? { text: `re:${unquoted(as)}:${unquoted(from[1])}` } : { name: unquoted(as), value: boundTo(local) };
    });
  }

  function exportsAt(at, found) {
    const next = at + found[0].length;
    if (/\b(?:type|interface)\b/.test(original.slice(at, next).replace(COMMENT, ""))) return [];
    if (found[1]) return [{ name: "default", value: valueAt(next) }];
    if (code[next] === "=") return [{ slot: "cjs", name: "default", value: valueAt(next + 1) }];
    const all = take(EXPORT_ALL, next, withStrings);
    if (all) return [{ text: all[1] ? `re:${unquoted(all[1])}:${unquoted(all[2])}` : `star:${unquoted(all[2])}` }];
    const list = take(EXPORT_LIST, next);
    return list ? listed(next + list[0].length) : declarationsAt(next);
  }

  function member([start, end]) {
    const at = past(GAP, start);
    if (code.startsWith("...", at)) return [{ text: "cjs:star" }];
    const named = (found, value) => [{ slot: "cjs", name: unquoted(found[1]), value }];
    const accessor = take(ACCESSOR, start, withStrings);
    if (accessor) return named(accessor, VALUE);
    const method = take(METHOD, start, withStrings);
    if (method) return named(method, callableAt(start + method[0].length));
    const keyed = take(KEYED, start, withStrings);
    if (keyed) return named(keyed, valueAt(start + keyed[0].length));
    const name = code.slice(at, end).trim();
    return name.startsWith("[") ? [] : [{ slot: "cjs", name, value: boundTo(name) }];
  }

  function commonJsAt(at, found) {
    const value = past(GAP, at + found[0].length);
    if (found[1]) return [{ slot: "cjs", name: found[1], value: valueAt(value) }];
    return code[value] === "{" ? parts(value + 1, closeOf(value)).flatMap(member) : [{ slot: "cjs", name: "default", value: valueAt(value) }];
  }

  const locals = [];
  const exported = [];
  for (const at of outer(0)) {
    locals.push(...declarationsAt(at));
    const esm = take(EXPORT, at);
    if (esm) exported.push(...exportsAt(at, esm));
    const commonJs = take(COMMONJS_EXPORT, at);
    if (commonJs) exported.push(...commonJsAt(at, commonJs));
  }
  const decoded = (item) => ({
    ...item,
    ...(item.text && { text: fromBytes(item.text) }),
    ...(item.name && { name: fromBytes(item.name), value: item.value.ref ? boundTo(fromBytes(item.value.ref)) : item.value }),
  });
  return { locals: locals.map(decoded), exported: exported.map(decoded) };
}

function exportsIn(source, language) {
  try {
    return parsedExports(source);
  } catch {
    return scannedExports(source, language);
  }
}

/**
 * What a JavaScript or TypeScript file exports, without what the exports do: names, kinds and the number of parameters.
 * @param {string} source
 * @param {string} ext the extension of the file, such as `.mjs`
 * @returns {{supported: true, hash: string, exports: string[]}|{supported: false, hash: null}}
 */
export function exportFingerprint(source, ext) {
  const language = maskLanguageOf(`file${ext}`);
  if (!SCRIPT_LANGUAGES.includes(language)) return { supported: false, hash: null };
  const { locals, exported } = exportsIn(source, language);
  const declared = new Map(locals.map(({ name, value }) => [name, value]));
  const tokens = exported.map(({ text, slot, name, value }) => {
    if (text) return text;
    const { kind, arity } = value.ref ? declared.get(value.ref) ?? VALUE : value;
    return [slot, ...(name === "default" ? [name, kind] : [kind, name]), arity].filter((part) => part !== undefined).join(":");
  });
  const exports = sorted(tokens);
  return { supported: true, hash: sha256(JSON.stringify(exports)), exports };
}

/** Runs git in `repo` alone: a `GIT_` variable of the caller could name another repository. */
function git(repo, args, input) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const ran = spawnSync("git", ["-C", repo, ...args], { env, input, maxBuffer: Infinity });
  if (ran.status !== 0) throw new Error(`git ${args[0]} failed in ${repo}: ${ran.error?.message ?? ran.stderr.toString().trim()}`);
  return ran.stdout;
}
const gitPaths = (repo, args) => git(repo, args).toString().split("\0").filter(Boolean);
const rootOf = (repo) => fs.realpathSync(git(repo, ["rev-parse", "--show-toplevel"]).toString().replace(/\n$/, ""));
const commitOf = (repo, ref) => git(repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]).toString().trim();

function headCommitOrNull(repo) {
  try {
    return commitOf(repo, "HEAD");
  } catch {
    return null;
  }
}

function foldersOf(files) {
  const folders = new Map();
  const folder = (name) => {
    if (!folders.has(name)) {
      folders.set(name, []);
      if (name !== ".") folder(dirname(name));
    }
    return folders.get(name);
  };
  for (const file of files) folder(dirname(file)).push(file);
  return folders;
}

function readBlobs(repo, ids) {
  const output = git(repo, ["cat-file", "--batch"], `${ids.join("\n")}\n`);
  let at = 0;
  return ids.map(() => {
    const start = output.indexOf("\n", at) + 1;
    const size = Number(output.toString("latin1", at, start).split(" ")[2]);
    at = start + size + 1;
    return output.toString("utf8", start, start + size);
  });
}

/** The files of a commit: `entries` by path, `folders` with the files each holds, and `read` for the texts of some of them. */
function committedFiles(repo, commit) {
  const entries = new Map();
  for (const row of gitPaths(repo, ["ls-tree", "-r", "-z", "--full-tree", commit])) {
    const [, mode, id, file] = /^(\d+) \w+ (\w+)\t(.*)$/s.exec(row);
    if (mode !== "160000") entries.set(file, { id, isLink: mode === "120000" });
  }
  return { entries, folders: foldersOf(entries.keys()), read: (files) => readBlobs(repo, files.map((file) => entries.get(file).id)) };
}

const NO_FILES = { entries: new Map(), folders: new Map(), read: () => [] };

/** Whether a folder of the working tree at `top` is reached through no link. Nothing behind a link is looked up. */
function unlinkedFolderMatcher(top) {
  const known = new Map([[".", true]]);
  const isUnlinked = (folder) => {
    if (!known.has(folder)) {
      known.set(folder, isUnlinked(dirname(folder)) && fs.lstatSync(path.join(top, folder), { throwIfNoEntry: false })?.isDirectory() === true);
    }
    return known.get(folder);
  };
  return isUnlinked;
}

/** As `committedFiles`, for the working tree with what git does not ignore. No file is looked up or read through a link. */
function workingFiles(repo) {
  const top = rootOf(repo);
  const isUnlinked = unlinkedFolderMatcher(top);
  const entries = new Map();
  for (const file of gitPaths(top, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])) {
    if (!isUnlinked(dirname(file))) continue;
    const stat = fs.lstatSync(path.join(top, file), { throwIfNoEntry: false });
    if (stat?.isFile() || stat?.isSymbolicLink()) entries.set(file, { isLink: stat.isSymbolicLink() });
  }
  const textOf = (file) => (entries.get(file).isLink ? fs.readlinkSync(path.join(top, file)) : fs.readFileSync(path.join(top, file), "utf8"));
  return { entries, folders: foldersOf(entries.keys()), read: (files) => files.map(textOf) };
}

const filesAt = (repo, commit) => (commit === null ? workingFiles(repo) : committedFiles(repo, commit));

/** `files` with the paths in `gone`, which are no longer there but may still be imported. */
function withGone(files, gone) {
  const entries = new Map([...files.entries, ...gone.map((file) => [file, { isGone: true }])]);
  const read = (wanted) => {
    const there = wanted.filter((file) => !entries.get(file).isGone);
    const texts = new Map(files.read(there).map((text, index) => [there[index], text]));
    return wanted.map((file) => texts.get(file) ?? "");
  };
  return { entries, folders: foldersOf(entries.keys()), read };
}

/** The matches of `pattern` in the text with its strings, whose first word is code and stands in no string. */
const matchesInCode = (pattern, code, withStrings) => [...withStrings.matchAll(pattern)].filter(({ 0: text, index }) => {
  const at = index + text.search(/\w/);
  return code[at] === withStrings[at];
});

const ancestorsOf = (file) => {
  const folders = [dirname(file)];
  while (folders.at(-1) !== dirname(folders.at(-1))) folders.push(dirname(folders.at(-1)));
  return folders;
};

const LEADS_OUT = /^\.\.(?:\/|$)/;

/** `file` as a path from `top`, the root of its repository. An absolute `file` may reach `top` through a link. */
function pathFromRoot(top, file) {
  const named = path.resolve(top, file);
  const found = ancestorsOf(named).filter((folder) => fs.existsSync(folder))
    .map((folder) => path.relative(top, path.join(fs.realpathSync(folder), path.relative(folder, named))))
    .findLast((fromTop) => !LEADS_OUT.test(fromTop));
  if (found === undefined) throw new UsageError(`${file} is not in the repository ${top}`);
  return path.normalize(found);
}

function namedFiles(repo, files) {
  const top = rootOf(repo);
  return files.map((file) => pathFromRoot(top, file));
}

const SCRIPT_EXTENSIONS = [".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx", ".json"];
const TYPED_SOURCES = { ".js": [".ts", ".tsx"], ".jsx": [".tsx"], ".mjs": [".mts"], ".cjs": [".cts"] };
const SCRIPT_LOAD = /(?<![\w$#]|(?<!\.\.)\.)(?:(?:from|import)\s*(?=["'])|(import|require)\s*\(\s*)/g;
const SCRIPT_LITERAL = /(?:"([^"\\\n]*)"|'([^'\\\n]*)')(\s*[,)])?/y;
const LOCAL_SPECIFIER = /^(?:\.{1,2}(?:\/|$)|[#/])/;

function scriptCandidates(file, specifier) {
  if (!specifier.startsWith(".")) return [];
  const base = join(dirname(file), specifier.replace(/[?#].*$/, "")).replace(/\/$/, "");
  const extension = extname(base);
  return [
    base,
    ...(TYPED_SOURCES[extension] ?? []).map((typed) => base.slice(0, -extension.length) + typed),
    ...SCRIPT_EXTENSIONS.flatMap((added) => [base + added, join(base, `index${added}`)]),
  ];
}

function scriptImports({ file, code, withStrings }) {
  const links = [];
  let isDynamic = false;
  let isComputed = false;
  for (const { 0: text, 1: loader, index } of matchesInCode(SCRIPT_LOAD, code, withStrings)) {
    SCRIPT_LITERAL.lastIndex = index + text.length;
    const literal = SCRIPT_LITERAL.exec(withStrings);
    const isLiteral = literal !== null && (!loader || literal[3] !== undefined);
    if (loader === "import") isDynamic = true;
    if (isLiteral) {
      const specifier = fromBytes(literal[1] ?? literal[2]);
      links.push({ shown: specifier, candidates: scriptCandidates(file, specifier), isLocal: LOCAL_SPECIFIER.test(specifier) });
    } else isComputed = true;
  }
  return { links, isDynamic: isDynamic || isComputed, isComputed };
}

const PYTHON_IMPORT = /(?:^|[;:])[^\S\n]*(?:from[^\S\n]*(\.*)[^\S\n]*([\w.]*?)\s*\bimport\b[^\S\n]*(\([^)]*\)|[^\n;]*)|import[^\S\n]+([^\n;]+))/gm;
const PYTHON_LOADER = /\b(?:import_module|__import__)\s*\(/;

const pythonNames = (list) => list.replace(/[()]/g, "").split(",").map((item) => item.trim().split(/\s+/)[0]).filter(Boolean);

function pythonImports({ file, code, files }) {
  const roots = ancestorsOf(file);
  const moduleLinks = (shown, from, parts, members, isRelative) => {
    const modules = from.map((root) => join(root, ...parts));
    return [
      { shown, candidates: from.flatMap((root) => parts.map((_, depth) => join(root, ...parts.slice(0, depth), "__init__.py"))), isLocal: false },
      {
        shown,
        candidates: modules.flatMap((module) => [module, ...members.map((member) => join(module, member))]).flatMap((module) => [`${module}.py`, join(module, "__init__.py")]),
        isLocal: isRelative || from.some((root) => files.folders.has(join(root, parts[0]))),
      },
    ];
  };
  const sourceRoots = roots.flatMap((root) => [root, join(root, "src")]);
  const links = [...code.replace(/\\\r?\n/g, " ").matchAll(PYTHON_IMPORT)].flatMap(([, dots, module, members, modules]) => {
    if (modules) return pythonNames(modules).flatMap((name) => moduleLinks(name, sourceRoots, name.split("."), [], false));
    const from = dots ? roots.slice(dots.length - 1, dots.length) : sourceRoots;
    return moduleLinks(dots + module, from, module.split(".").filter(Boolean), pythonNames(members), dots !== "");
  });
  const isComputed = PYTHON_LOADER.test(code);
  return { links, isDynamic: isComputed, isComputed };
}

const manifestsNamed = (files, name) => {
  const found = [...files.entries.keys()].filter((file) => basename(file) === name && !files.entries.get(file).isLink);
  return files.read(found).map((text, index) => ({ folder: dirname(found[index]), text }));
};

const goModules = (files) => manifestsNamed(files, "go.mod").flatMap(({ folder, text }) => {
  const name = /^\s*module\s+"?([^\s"]+)/m.exec(text)?.[1];
  return name ? [{ folder, name }] : [];
});

const GO_IMPORT = /^[^\S\n]*import\b\s*(?:\([^)]*\)|[^\n]*)/gm;
const isGoTest = (file) => file.endsWith("_test.go");

function goImports({ file, code, withStrings, files, projectOf }) {
  const filesIn = (folder) => (files.folders.get(folder) ?? []).filter((name) => name.endsWith(".go"));
  const ownPackage = filesIn(dirname(file)).filter((name) => name !== file && (isGoTest(file) || !isGoTest(name)));
  const imported = matchesInCode(GO_IMPORT, code, withStrings).flatMap(([statement]) => [...statement.matchAll(/["`]([^"`\n]+)["`]/g)].map(([, name]) => name));
  const links = imported.map((name) => {
    const folders = projectOf(goModules).filter((module) => `${name}/`.startsWith(`${module.name}/`)).map((module) => join(module.folder, name.slice(module.name.length)));
    return { shown: name, candidates: folders.flatMap(filesIn).filter((candidate) => !isGoTest(candidate)), isLocal: folders.length > 0 };
  });
  return { links: [{ shown: "its package", candidates: ownPackage, isLocal: false }, ...links] };
}

function classFolders(files) {
  return manifestsNamed(files, "composer.json").flatMap(({ folder, text }) => {
    let manifest;
    try {
      manifest = JSON.parse(text);
    } catch {
      return [];
    }
    return ["autoload", "autoload-dev"].flatMap((section) => Object.entries(manifest?.[section]?.["psr-4"] ?? {}))
      .flatMap(([prefix, bases]) => [bases].flat().map((base) => ({ prefix, folder: join(folder, base) })));
  });
}

const PHP_LOAD = /(?<![\w$>:\\])(?:require|include)(?:_once)?\b([^;]*)/gi;
const PHP_FILE = /^\s*\(?\s*(?:(?:(__DIR__)|(dirname\(\s*__DIR__\s*\)))\s*\.\s*)?(?:"([^"$\\]*)"|'([^'\\]*)')\s*\)?\s*$/;
const PHP_NAMESPACE = /(?<![\w$\\])namespace\s+([\w\\]+)/g;
const PHP_USE = /(?<![\w$\\])use\s+((?:(?:function|const)\s+)?[\w\\][^;]*)/g;
const PHP_USE_GROUP = /^([\w\\]+)\\\s*\{([^}]*)\}/;
const PHP_USED = /^\s*(?:(?:function|const)\s+)?\\?([\w\\]+)(?:\s+as\s+(\w+))?/;
const PHP_NAME = /\\?[A-Za-z_]\w*(?:\\\w+)*/g;

function usedClasses(code) {
  return [...code.matchAll(PHP_USE)].flatMap(([, text]) => {
    const list = text.replace(/^(?:function|const)\s+/, "");
    const group = PHP_USE_GROUP.exec(list);
    const prefix = group ? `${group[1].replace(/^\\/, "")}\\` : "";
    return (group ? group[2] : list).split(",").flatMap((item) => {
      const used = PHP_USED.exec(item);
      return used ? [{ name: prefix + used[1], alias: used[2] ?? used[1].split("\\").at(-1) }] : [];
    });
  });
}

function phpImports({ file, code, withStrings, projectOf }) {
  const links = [];
  let isComputed = false;
  const folder = dirname(file);
  for (const [, argument] of matchesInCode(PHP_LOAD, code, withStrings)) {
    const found = PHP_FILE.exec(argument);
    if (found) {
      const [, here, above, double, single] = found;
      const bases = here ? [folder] : above ? [dirname(folder)] : ancestorsOf(file);
      const shown = fromBytes(double ?? single);
      links.push({ shown, candidates: bases.map((base) => join(base, shown)), isLocal: true });
    } else isComputed = true;
  }

  const rulesFor = (name) => projectOf(classFolders).filter(({ prefix }) => name.startsWith(prefix));
  const filesOf = (name) => rulesFor(name).map((rule) => join(rule.folder, `${name.slice(rule.prefix.length).replaceAll("\\", "/")}.php`));
  const used = usedClasses(code);
  for (const { name } of used) links.push({ shown: name, candidates: filesOf(name), isLocal: rulesFor(name).length > 0 });
  const namespaces = [...code.matchAll(PHP_NAMESPACE)].map(([, name]) => name);
  for (const name of new Set(code.match(PHP_NAME))) {
    const [first, ...rest] = name.split("\\");
    const names = first === "" ? [rest.join("\\")] : [
      ...namespaces.map((namespace) => `${namespace}\\${name}`),
      ...used.filter(({ alias }) => alias === first).map((use) => [use.name, ...rest].join("\\")),
    ];
    links.push({ shown: name, candidates: names.flatMap(filesOf), isLocal: false });
  }
  return { links, isDynamic: isComputed, isComputed };
}

const rustCrates = (files) => manifestsNamed(files, "Cargo.toml").map(({ folder, text }) => ({
  folder,
  names: text.split(/^(?=\[)/m).filter((section) => /^\[(?:package|lib)\]/.test(section))
    .flatMap((section) => /^\s*name\s*=\s*["']([^"']+)/m.exec(section)?.[1].replaceAll("-", "_") ?? []),
}));

const RUST_MODULE = /(?<![\w#])mod\s+(\w+)\s*;/g;
const RUST_PATH = /(?<![\w:])(\w+)::((?:\w+::)*\w+)?/g;
const RUST_USE = /(?<![\w#])use\b([\w\s:{},*$#\x80-\xff]+);/g;
const RUST_USE_GROUP = /([^{},]*)\{([^{}]*)\}/;
const IN_OWN_CRATE = ["crate", "super", "self"];

/** The full path of each member of a Rust `use` tree. */
function usedPaths(tree) {
  let paths = tree.replace(/\sas\s+[^\s,{}]+/g, "").replace(/\s/g, "");
  while (RUST_USE_GROUP.test(paths)) {
    paths = paths.replace(RUST_USE_GROUP, (_, prefix, members) => members.split(",").filter(Boolean).map((member) => prefix + member).join(","));
  }
  return paths.split(",").map((used) => used.replace(/^::/, ""));
}

function rustImports({ file, code, projectOf }) {
  const crates = projectOf(rustCrates);
  const own = ancestorsOf(file).map((folder) => crates.find((crate) => crate.folder === folder)).find(Boolean);
  const inFolder = (folder, name) => [join(folder, `${name}.rs`), join(folder, name, "mod.rs")];
  const modules = [...code.matchAll(RUST_MODULE)].map(([, name]) => ({
    shown: `mod ${name}`, candidates: [dirname(file), file.replace(/\.rs$/, "")].flatMap((folder) => inFolder(folder, name)), isLocal: true,
  }));
  const withoutGroups = code.replace(RUST_USE, (_, tree) => usedPaths(tree).map((used) => `${used};`).join(" "));
  const paths = [...withoutGroups.matchAll(RUST_PATH)].flatMap(([shown, first, rest = ""]) => {
    const isOwn = IN_OWN_CRATE.includes(first);
    const crate = isOwn ? own : crates.find(({ names }) => names.includes(first));
    if (!crate) return isOwn ? [{ shown, candidates: [], isLocal: true }] : [];
    const source = join(crate.folder, "src");
    const segments = rest.split("::");
    const named = segments.flatMap((name, depth) => inFolder(join(source, ...segments.slice(0, depth)), name));
    return [{ shown, candidates: [join(source, "lib.rs"), join(source, "main.rs"), ...named], isLocal: true }];
  });
  return { links: [...modules, ...paths] };
}

const IMPORT_READERS = { javascript: scriptImports, typescript: scriptImports, python: pythonImports, go: goImports, php: phpImports, rust: rustImports };
const MASK = { keepsTests: true };
const importReaderOf = (file) => IMPORT_READERS[maskLanguageOf(file)] ?? null;

const RUST_TEST = /#\s*\[\s*(?:\w+\s*::\s*)*\w*test/;

/**
 * A function that gives for some of `files` what each imports: `{imports, isDynamic, problem, holdsRustTests}`, where
 * `problem` says why there may be more imports than those, or is null.
 */
function importsReader(files) {
  const projects = new Map();
  const projectOf = (readProject) => {
    if (!projects.has(readProject)) projects.set(readProject, readProject(files));
    return projects.get(readProject);
  };
  const importsOf = (file, text) => {
    const readImports = importReaderOf(file);
    const { isLink } = files.entries.get(file);
    if (!isLink && !readImports) return { imports: [], isDynamic: false, problem: `${file} is in a language whose imports are not read` };
    const language = maskLanguageOf(file);
    const code = isLink ? "" : toBytes(maskNonCode(text, language, MASK));
    const { links, isDynamic, isComputed } = isLink
      ? { links: [{ shown: text, candidates: [join(dirname(file), text)], isLocal: true }] }
      : readImports({ file, files, projectOf, code, withStrings: toBytes(maskCommentsAndTypes(text, language, MASK)) });
    const found = links.map(({ candidates }) => candidates.filter((candidate) => files.entries.has(candidate)));
    const missing = links.find(({ isLocal }, index) => isLocal && found[index].length === 0);
    return {
      imports: sorted(found.flat()),
      isDynamic,
      problem: isComputed ? `${file} loads a file whose name is computed` : missing ? `${file} imports ${missing.shown}, which is no file of the repository` : null,
      holdsRustTests: language === "rust" && RUST_TEST.test(code),
    };
  };
  return (wanted) => {
    const texts = files.read(wanted);
    return wanted.map((file, index) => importsOf(file, texts[index]));
  };
}

const INSTALLED_PACKAGE = /(?:^|\/)node_modules\//;

const IN_RUNNER_FOLDER = /(?:^|\/)(?:__tests__\/.+\.[cm]?[jt]sx?|tests\/[^/]+\.rs)$/;
const IN_FIXTURE_OR_DOT_FOLDER = /(?:^|\/)(?:fixtures|__fixtures__|\.[^/]+)\//;
const SCRIPT_TEST_NAME = /\.(?:test|spec)\.(?:[^/]+\.)?[cm]?[jt]sx?$/;
const SCRIPT_TEST_MARK = /\.(?:test|spec)(?=\.)/g;

const isTestName = (name) => SCRIPT_TEST_NAME.test(name) || TEST_PATH_RE.test(name.replace(SCRIPT_TEST_MARK, ""));

/**
 * A matcher for the repository's own files that a test runner takes by their name, or that a glob names. A helper, a
 * fixture or a snapshot beside the tests is none. A Rust file in a test folder is one when it holds tests.
 */
function testFileMatcher(testGlobs) {
  const globs = testGlobs.map(globToRe);
  const isConventional = (file, holdsRustTests) =>
    isTestName(basename(file)) || IN_RUNNER_FOLDER.test(file) || (holdsRustTests && TEST_PATH_RE.test(file));
  return (file, { holdsRustTests = false } = {}) => !INSTALLED_PACKAGE.test(file)
    && (globs.some((glob) => glob.test(file)) || (!IN_FIXTURE_OR_DOT_FOLDER.test(file) && isConventional(file, holdsRustTests)));
}

function graphOf(files, testGlobs) {
  const names = sorted(files.entries.keys());
  const read = importsReader(files)(names);
  const forward = new Map(names.map((file, index) => [file, read[index].imports]));
  const reverse = new Map(names.map((file) => [file, []]));
  for (const [file, imports] of forward) for (const imported of imports) reverse.get(imported).push(file);
  const dynamicFiles = names.filter((_, index) => read[index].isDynamic);
  const isTestFile = testFileMatcher(testGlobs);
  return {
    files: names,
    tests: names.filter((file, index) => isTestFile(file, read[index]) && !files.entries.get(file).isGone),
    forward,
    reverse,
    dynamic_files: dynamicFiles,
    graph_sha256: sha256(JSON.stringify([[...forward], dynamicFiles])),
  };
}

/**
 * The static imports between the files of a repository.
 * @param {string} repo a directory of the repository
 * @param {object} [o]
 * @param {string|null} [o.ref] a commit, or null for the working tree with its new files that git does not ignore
 * @param {string[]} [o.testGlobs] the globs of test files beyond the conventions
 * @returns {{files: string[], tests: string[], forward: Map<string, string[]>, reverse: Map<string, string[]>, dynamic_files: string[], graph_sha256: string}}
 *   `dynamic_files` hold an `import(...)`, or load a file by a name that is computed
 */
export function buildImportGraph(repo, { ref = null, testGlobs = [] } = {}) {
  return graphOf(filesAt(repo, ref === null ? null : commitOf(repo, ref)), testGlobs);
}

const DIFF = ["diff", "-z", "--name-only", "--no-renames", "--no-relative", "--no-ext-diff", "--ignore-submodules=none"];

function changedIn(repo, base, head) {
  const committed = base === null ? [] : gitPaths(repo, [...DIFF, `${base}..${head ?? "HEAD"}`]);
  if (head !== null) return committed;
  const untracked = gitPaths(repo, ["ls-files", "-z", "--others", "--exclude-standard", "--full-name", "--", ":/"]);
  return [...committed, ...gitPaths(repo, DIFF), ...gitPaths(repo, [...DIFF, "--cached"]), ...untracked];
}

const TEST_RUNNER_CONFIG = /(?:^|\/)(?:(?:vitest|vite|jest)\.config\.[^/]+|pytest\.ini|tox\.ini|tsconfig[^/]*\.json|phpunit\.xml[^/]*)$/;
const SHARED_TEST_HELPER = /(?:^|\/)(?:(?:helpers|support)\/.+|conftest\.py|setupTests\.[^/]+)$/;

const DOCUMENT = /\.(?:mdx?|rst|txt|adoc)$/i;

/** Why a change of `file` can reach tests that the graph does not show, or null. */
function unboundedReason(file, graph, loadersBefore, testGlobs) {
  if (isManifestOrLockfile(file)) return `${file} is a package manifest or a lockfile`;
  if (INSTALLED_PACKAGE.test(file)) return `${file} belongs to an installed package`;
  if (TEST_RUNNER_CONFIG.test(file)) return `${file} configures a test runner`;
  if (SHARED_TEST_HELPER.test(file)) return `${file} is a shared test helper`;
  if (graph.dynamic_files.includes(file)) return `${file} loads files at run time`;
  if (loadersBefore.includes(file)) return `${file} loaded files at run time before the change`;
  if (importReaderOf(file) || testFileMatcher(testGlobs)(file) || (DOCUMENT.test(file) && !testPathMatcher(testGlobs)(file))) return null;
  return `${file} is in a language whose imports are not read`;
}

function loadersAmong(files, names) {
  const there = names.filter((file) => files.entries.has(file));
  const read = importsReader(files)(there);
  return there.filter((_, index) => read[index].isDynamic);
}

const isSiblingTest = (test, file) => {
  const stem = basename(file, extname(file));
  return dirname(test) === dirname(file) && [`${stem}.test.`, `${stem}.spec.`, `test_${stem}.`].some((start) => basename(test).startsWith(start));
};

function importersOf(graph, changed) {
  const seen = new Set(changed);
  const levels = [changed];
  while (levels.at(-1).length) {
    const next = sorted(levels.at(-1).flatMap((file) => graph.reverse.get(file))).filter((file) => !seen.has(file));
    for (const file of next) seen.add(file);
    levels.push(next);
  }
  return { near: [...changed, ...levels[1] ?? []], far: levels.slice(2).flat() };
}

function changedInterfaces(before, after, changed) {
  const fingerprint = (files, file) => exportFingerprint(files.entries.has(file) ? files.read([file])[0] : "", extname(file));
  return changed.filter((file) => fingerprint(before, file).hash !== fingerprint(after, file).hash);
}

/**
 * The tests that a change can reach through static imports, or every test when the imports cannot tell.
 * @param {object} o
 * @param {string} o.repo a directory of the repository
 * @param {string[]|null} [o.changedFiles] absolute paths, or paths from the root of the repository; null takes them from git
 * @param {string|null} [o.base] the commit before the change; `HEAD`, if there is one, when neither it nor `head` is given
 * @param {string|null} [o.head] the commit with the change, or null for the working tree with its new files
 * @param {string[]} [o.testGlobs] the globs of test files beyond the conventions
 * @returns {{tests: string[], direct: string[], transitive: string[], interface_changed: string[], fallback_all: boolean, fallback_reason: string|null, graph_sha256: string}}
 *   `direct` are the changed tests, the tests that import a changed file and those beside it; `interface_changed` are the
 *   changed JavaScript and TypeScript files with other exports than before
 * @throws {UsageError} when a changed file is not in the repository
 */
export function reachableTests({ repo, changedFiles = null, base = null, head = null, testGlobs = [] }) {
  if (head !== null && base === null) throw new Error("a head needs the base to compare it with");
  const baseId = base === null ? headCommitOrNull(repo) : commitOf(repo, base);
  const headId = head === null ? null : commitOf(repo, head);
  const changed = sorted(changedFiles ? namedFiles(repo, changedFiles) : changedIn(repo, baseId, headId));
  const before = baseId === null ? NO_FILES : committedFiles(repo, baseId);
  const present = filesAt(repo, headId);
  const graph = graphOf(withGone(present, changed.filter((file) => !present.entries.has(file))), testGlobs);

  const loadersBefore = loadersAmong(before, changed);
  const reason = changed.map((file) => unboundedReason(file, graph, loadersBefore, testGlobs)).find(Boolean) ?? null;
  const { near, far } = importersOf(graph, changed);
  const direct = graph.tests.filter((test) => near.includes(test) || changed.some((file) => isSiblingTest(test, file)));
  const transitive = graph.tests.filter((test) => far.includes(test) && !direct.includes(test));
  return {
    tests: reason ? graph.tests : sorted([...direct, ...transitive]),
    direct,
    transitive,
    interface_changed: changedInterfaces(before, present, changed),
    fallback_all: reason !== null,
    fallback_reason: reason,
    graph_sha256: graph.graph_sha256,
  };
}

const COMMIT_ID = /^[0-9a-f]{40}$/;
const CLOSURE_CACHE_LIMIT = 4096;
const closureCache = new Map();

function closuresOf(files, entryFiles) {
  const known = new Map();
  const readImports = importsReader(files);
  let next = entryFiles.filter((file) => files.entries.has(file));
  while (next.length) {
    readImports(next).forEach((found, index) => known.set(next[index], found));
    next = sorted(next.flatMap((file) => known.get(file).imports)).filter((file) => !known.has(file));
  }
  return entryFiles.map((entryFile) => {
    if (!known.has(entryFile)) return { files: [], reason: `${entryFile} is no file of the repository` };
    const visited = new Set([entryFile]);
    for (const file of visited) for (const imported of known.get(file).imports) visited.add(imported);
    return { files: [...visited], reason: [...visited].map((file) => known.get(file).problem).find(Boolean) ?? null };
  });
}

/**
 * Every file that `entryFiles` import, directly or through others, with those files themselves. What was found at a commit
 * is kept for the life of the process.
 * @param {{repo: string, entryFiles: string[], ref?: string|null}} o `ref` is a commit, or null for the working tree
 * @returns {{files: string[], complete: boolean, reason: string|null}} `complete` is false when there may be more such files,
 *   and `reason` then says why
 */
export function transitiveClosure({ repo, entryFiles, ref = null }) {
  const keyOf = (commit, entryFile) => `${path.resolve(repo)}\0${commit}\0${entryFile}`;
  const wanted = sorted(entryFiles);
  const isKnown = COMMIT_ID.test(ref) && wanted.every((entryFile) => closureCache.has(keyOf(ref, entryFile)));
  const commit = ref === null || isKnown ? ref : commitOf(repo, ref);
  const found = new Map(wanted.map((entryFile) => [entryFile, closureCache.get(keyOf(commit, entryFile))]));
  const missing = wanted.filter((entryFile) => !found.get(entryFile));
  if (missing.length) {
    closuresOf(filesAt(repo, commit), missing).forEach((closure, index) => {
      found.set(missing[index], closure);
      if (commit !== null) closureCache.set(keyOf(commit, missing[index]), closure);
      if (closureCache.size > CLOSURE_CACHE_LIMIT) closureCache.delete(closureCache.keys().next().value);
    });
  }
  const closures = [...found.values()];
  const reason = closures.map((closure) => closure.reason).find(Boolean) ?? null;
  return { files: sorted(closures.flatMap((closure) => closure.files)), complete: reason === null, reason };
}

/**
 * A function that gives the files `entries` stand for at a commit: an entry that is a file, and the files with readable
 * imports under an entry that is a folder. Any other entry stands for none.
 * @param {string} repo a directory of the repository
 * @param {string} commit
 * @returns {(entries: string[]) => string[]}
 */
export function sourceFilesAt(repo, commit) {
  const names = [...committedFiles(repo, commit).entries.keys()];
  return (entries) => names.filter((file) => entries.some((entry) =>
    file === entry || (file.startsWith(`${entry.replace(/\/$/, "")}/`) && importReaderOf(file) !== null)));
}
