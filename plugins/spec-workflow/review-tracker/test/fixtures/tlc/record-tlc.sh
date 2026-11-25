#!/bin/sh
# A TLC_CMD for tlc-check.sh that runs the real TLC and records what the runner saw, for capture.sh.
#   REC_DIR          where to write <Config>.out (the output), <Config>.rc (TLC's exit code)
#   TLA2TOOLS_JAR    the jar
#   REC_EXTRA        extra TLC flags in front of the runner's (capture.sh uses -continue for one fixture)
# The recorded output has the temp directory written as /work and the home directory as ~.
cfg=""; prev=""
for a in "$@"; do
  [ "$prev" = -config ] && cfg=$a
  prev=$a
done
base=${cfg%.cfg}
java -XX:+UseParallelGC -cp "$TLA2TOOLS_JAR" tlc2.TLC ${REC_EXTRA:-} "$@" > "$REC_DIR/$base.raw" 2>&1
rc=$?
here=$(pwd -P)
sed -e "s#$here#/work#g" \
    -e 's#/\(private/\)\{0,1\}var/folders/[A-Za-z0-9_]*/[A-Za-z0-9_]*/T/#/tmp/#g' \
    -e "s#$HOME#~#g" "$REC_DIR/$base.raw" > "$REC_DIR/$base.out"
echo "$rc" > "$REC_DIR/$base.rc"
cat "$REC_DIR/$base.out"
exit $rc
