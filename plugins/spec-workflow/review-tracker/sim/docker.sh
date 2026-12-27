#!/bin/sh
# The stand-in container runtime. Unlike test/fixtures/fake-docker it EXECUTES an `exec` in the deployment's own source snapshot,
# so a container verdict follows from the code that was deployed. SIM is replaced at install by the world's directory.
# faults/<name>: line 1 = how many more times it strikes (-1: until repaired), the rest = the message.
SIM=@SIM@
fault() {
  f="$SIM/faults/$1"
  [ -s "$f" ] || return 1
  n=$(sed -n 1p "$f"); MSG=$(sed 1d "$f")
  [ "$n" = 0 ] && return 1
  [ "$n" -gt 0 ] && { sed "1s/.*/$((n - 1))/" "$f" > "$f.t" && mv "$f.t" "$f"; }
  echo "$1" >> "$SIM/struck.log"
  return 0
}
[ "$1" = --context ] && shift 2
case "$1" in
  info) echo 8000000000; exit 0;;
  inspect)
    shift; fmt=
    while [ $# -gt 0 ]; do case "$1" in --format) fmt=$2; shift 2;; -*) shift;; *) break;; esac; done
    for id in "$@"; do case "$fmt" in *.Id*) echo "$id sha256:image-of-$id";; *) echo "sha256:image-of-$id";; esac; done; exit 0;;
  image)
    case "$2" in
      inspect) for t in "$@"; do :; done; grep -qxF -- "$t" "$SIM/images" 2>/dev/null && { echo sha256:image; exit 0; }; echo "Error: No such image" >&2; exit 1;;
      *) exit 0;;
    esac;;
  rmi) exit 0;;
  compose) shift;;
  *) echo "sim docker: unsupported $1" >&2; exit 1;;
esac
dir=. file=
while [ $# -gt 0 ]; do
  case "$1" in
    --project-directory) dir=$2; shift 2;;
    -f) file=$2; shift 2;;
    -p|--env-file) shift 2;;
    -*) shift;;
    *) break;;
  esac
done
sub=$1; shift
case "$sub" in
  config) fault docker-config && { echo "$MSG" >&2; exit 1; }; cat "$file"; exit 0;;
  up)
    case " $* " in *" --build "*) fault docker-build && { echo "$MSG" >&2; exit 17; };; esac
    fault docker-up && { echo "$MSG" >&2; exit 1; }
    exit 0;;
  ps)
    st=running; h=healthy
    fault docker-unhealthy && h=unhealthy
    for s in $(cat "$SIM/services"); do echo "{\"ID\":\"c-$s\",\"Service\":\"$s\",\"State\":\"$st\",\"Health\":\"$h\"}"; done; exit 0;;
  logs) exit 0;;
  down) fault docker-down && { echo "$MSG" >&2; exit 1; }; exit 0;;
  exec)
    while [ $# -gt 0 ]; do case "$1" in -e|--env) shift 2;; -*) shift;; *) break;; esac; done
    svc=$1; shift
    fault docker-daemon && { echo "$MSG" >&2; exit 1; }
    fault docker-network && { echo "$MSG" >&2; exit 1; }
    # the merged head: a check can fail there although every lane passed it
    if grep -q '"merge:' "$dir/../deployment.json" 2>/dev/null; then
      case "$*" in *AC-*|*T-*|*check-*) fault merged-check && { echo "$MSG" >&2; exit 1; };; esac
    fi
    cd "$dir" || exit 1
    if [ "$(ls src/clash-* 2>/dev/null | wc -l)" -gt 1 ] && ! [ -f src/glue.txt ]; then
      case "$*" in *AC-*) echo "AssertionError: the two changes contradict each other" >&2; exit 1;; esac
    fi
    SPEC_IN_CONTAINER=1; export SPEC_IN_CONTAINER
    exec "$@";;
esac
echo "sim docker: unsupported compose $sub" >&2; exit 1
