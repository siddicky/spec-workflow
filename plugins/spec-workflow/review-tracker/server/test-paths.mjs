// The one test-path matcher for spec-ralph. bin/lane-iter.mjs (which test files a lane changed, for the attester
// and the Jev test-integrity pass) and the server (jev-integrity's isTestPath, impl's gate scope and check-body
// lookup) used two different heuristics; one live repo had every lane report "no test files changed". Both import
// this module now. The runners load it from ../server/; picomatch resolves from server/node_modules.
//
// A plan with an unusual layout extends it with backticked globs under "## Test paths" (impl.mjs parsePlan); the
// globs are passed to lane-iter as --test-paths.

// By convention, across the common languages: a tests/test/__tests__/spec/specs directory (any case of the first
// letter, e.g. Symfony's Tests/), pytest's test_*.py, *_test.<ext> (Go, Python, Elixir, ...), *.test.<ext> and
// *.spec.<ext> (JS/TS), RSpec's *_spec.rb, and JUnit/xUnit/PHPUnit-style FooTest / FooTests / FooSpec classes.
import picomatch from "picomatch";

export const TEST_PATH_RE =
  /(^|\/)([Tt]ests?|__tests__|[Ss]pecs?)\/|(^|\/)test_[^/]+\.py$|[^/]_test\.[^/]+$|\.(test|spec)\.[^/]+$|_spec\.rb$|[^/](Test|Tests|Spec)\.(java|kt|kts|scala|groovy|cs|php|swift)$/;

// Globs are picomatch globs: `**` spans directories, `*` and `?` stay within one segment, and braces, brackets and
// extglobs work (`src/**/*.{ts,tsx}`). Two local rules on top: a leading `./` is dropped, and a glob ending in `/`
// covers the tree under it. Dotfiles match like any other name.
export function globToRe(glob) {
  let g = glob.replace(/^\.\//, "");
  if (g.endsWith("/")) g += "**";
  return picomatch.makeRe(g, { dot: true });
}

// A matcher for one repo: the conventions plus the plan's extra globs.
export function testPathMatcher(globs = []) {
  const extra = (globs ?? []).filter((g) => typeof g === "string" && g.trim()).map(globToRe);
  return (p) => TEST_PATH_RE.test(p) || extra.some((re) => re.test(p));
}

export const isTestPath = (p, globs = []) => testPathMatcher(globs)(p);

export const TEST_PROGRAM_RE = /(?:^|[\s/])(?:pytest|py\.test|jest|vitest|mocha|ava|jasmine|tox|nox|rspec|phpunit|pest|ctest|behave|playwright|cypress)(?:\s|$)/;
export const TEST_SUBCOMMAND_RE =
  /(?:^|\s)(?:(?:go|cargo|dotnet|swift|mix|deno|bun|flutter|dart|zig)\s+test|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test[\w:.-]*|(?:make|just)\s+(?:test|check)[\w:.-]*|(?:gradle|\.\/gradlew|mvn|\.\/mvnw)\s.*\btest\b|node\s+(?:\S+\s+)*--test|python[\d.]*\s+-m\s+(?:pytest|unittest))(?:\s|$)/;
