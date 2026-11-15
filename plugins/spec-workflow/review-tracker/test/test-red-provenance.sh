#!/bin/zsh
TD=${RT_TD:-${0:A:h}}
node "$TD/red-provenance.mjs" || exit 1
print "1 passed, 0 failed"
