#!/bin/zsh
TD=${RT_TD:-${0:A:h}}
node "$TD/ref-diffs.mjs" || exit 1
