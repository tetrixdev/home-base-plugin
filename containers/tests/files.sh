#!/bin/bash
# files.sh >home-base.tar.gz : what a container gets, made by the lines of install.sh, from the files as they are now, committed or not.
set -euo pipefail
cd "$(dirname "$0")/../.."
LIB=$(mktemp -d); trap 'rm -rf "$LIB"' EXIT; mkdir "$LIB/source"
git archive "$(tests=$(git stash create); echo "${tests:-HEAD}")" | tar -x -C "$LIB/source"
eval "$(grep '^tar -C $LIB/source ' containers/install.sh)"
cat "$LIB/home-base.tar.gz"
