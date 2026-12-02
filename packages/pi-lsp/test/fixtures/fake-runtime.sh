#!/bin/sh
# Fake container runtime for tests: mirrors the flag-parsing contract of
# `docker exec -i [-e K=V] [-w dir] <name> <cmd...>` and Apple
# `container exec -i [-e] [--cwd] <id> <cmd...>`, running the command with
# inherited stdio. Exits 64 on unexpected argv so tests fail when the client
# builds the wrong exec argv.
[ "$1" = "exec" ] && [ "$2" = "-i" ] || exit 64
shift 2
while :; do
  case "$1" in
    -e | -w)
      [ $# -ge 2 ] || exit 64
      shift 2
      ;;
    *) break ;;
  esac
done
[ $# -ge 2 ] || exit 64
shift
exec "$@"
