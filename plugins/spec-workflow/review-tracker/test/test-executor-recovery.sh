#!/bin/zsh
TD=${RT_TD:-${0:A:h}}
node "$TD/executor-recovery.mjs"
