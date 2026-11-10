// The one test-path matcher for spec-ralph. bin/lane-iter.mjs (which test files a lane changed, for the attester
// and the Jev test-integrity pass) and the server (jev-integrity's isTestPath, impl's gate scope and check-body
// lookup) used two different heuristics; one live repo had every lane report "no test files changed". Both import
// this module now. No dependencies: the runners load it from ../server/.
//
// A plan with an unusual layout extends it with backticked globs under "## Test paths" (impl.mjs parsePlan); the
// globs are passed to lane-iter as --test-paths.

// By convention, across the common languages: a tests/test/__tests__/spec/specs directory (any case of the first
// letter, e.g. Symfony's Tests/), pytest's test_*.py, *_test.<ext> (Go, Python, Elixir, ...), *.test.<ext> and
// *.spec.<ext> (JS/TS), RSpec's *_spec.rb, and JUnit/xUnit/PHPUnit-style FooTest / FooTests / FooSpec classes.
export const TEST_PATH_RE =
  /(^|\/)([Tt]ests?|__tests__|[Ss]pecs?)\/|(^|\/)test_[^/]+\.py$|[^/]_test\.[^/]+$|\.(test|spec)\.[^/]+$|_spec\.rb$|[^/](Test|Tests|Spec)\.(java|kt|kts|scala|groovy|cs|php|swift)$/;

// `**` spans directories, `*` and `?` stay within one path segment; a glob ending in `/` covers the tree.
export function globToRe(glob) {
  let g = glob.replace(/^\.\//, "");
  if (g.endsWith("/")) g += "**";
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*" && g[i + 1] === "*") {
      re += g[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += g[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

// A matcher for one repo: the conventions plus the plan's extra globs.
export function testPathMatcher(globs = []) {
  const extra = (globs ?? []).filter((g) => typeof g === "string" && g.trim()).map(globToRe);
  return (p) => TEST_PATH_RE.test(p) || extra.some((re) => re.test(p));
}

export const isTestPath = (p, globs = []) => testPathMatcher(globs)(p);
