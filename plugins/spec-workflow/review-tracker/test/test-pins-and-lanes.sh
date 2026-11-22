#!/bin/zsh
# Plan pins and lane rules (pins-and-lanes.mjs).
TD=${RT_TD:-${0:A:h}}
node "$TD/pins-and-lanes.mjs"
