#!/bin/sh
# Shows notes and pages with made-up data, in a home base of its own: sh scripts/knowledge-demo.sh FOLDER [PORT]
# It touches no other home base. Ctrl+C stops it; the folder stays, and can go on later or be deleted.
[ -n "$1" ] || { echo "Give a folder for its data."; exit 1; }
ROOT=$(cd "$(dirname "$0")/.." && pwd)
export HOME_BASE_DATA="$1" HOME_BASE_PORT="${2:-8340}"
HB="$ROOT/home-base"; EXAMPLES="$ROOT/plugin/skills/knowledge/examples"
"$HB" claude off >/dev/null && "$HB" knowledge on || exit 1
"$HB" start & RUNS=$!
trap 'kill $RUNS; wait $RUNS' INT TERM
i=0; until "$HB" knowledge find >/dev/null 2>&1; do i=$((i+1)); [ $i -lt 120 ] && kill -0 $RUNS 2>/dev/null || { echo "It does not start."; kill $RUNS; exit 1; }; sleep .5; done
if [ "$("$HB" knowledge find --shared)" = "[]" ]; then
  "$HB" knowledge save --shared <<'DATA'
[{"kind": "list", "title": "Groceries", "source": "groceries", "parts": [
   {"kind": "entry", "title": "coffee"}, {"kind": "entry", "title": "bananas", "data": {"amount": 6}}, {"kind": "entry", "title": "dishwasher tablets", "data": {"done": true}}]},
 {"kind": "recipe", "title": "Lasagne", "data": {"servings": 4, "minutes": 75}, "text": "Fry the onion and the mince. Add the tomatoes and let it simmer.\nMake layers with the sheets and the cheese.\nBake for 40 minutes at 180 degrees.", "parts": [
   {"kind": "ingredient", "title": "lasagne sheets", "data": {"amount": 250, "unit": "g"}}, {"kind": "ingredient", "title": "mince", "data": {"amount": 500, "unit": "g"}},
   {"kind": "ingredient", "title": "tinned tomatoes", "data": {"amount": 800, "unit": "g"}}, {"kind": "ingredient", "title": "onion", "data": {"amount": 1}}, {"kind": "ingredient", "title": "grated cheese", "data": {"amount": 150, "unit": "g"}}]},
 {"kind": "recipe", "title": "Pancakes", "data": {"servings": 4, "minutes": 30}, "text": "Mix, let it rest for ten minutes, and bake.", "parts": [
   {"kind": "ingredient", "title": "flour", "data": {"amount": 250, "unit": "g"}}, {"kind": "ingredient", "title": "milk", "data": {"amount": 0.5, "unit": "l"}}, {"kind": "ingredient", "title": "eggs", "data": {"amount": 2}}]}]
DATA
  "$HB" knowledge save '{"kind": "recipe", "title": "Birthday cake (a surprise)", "data": {"servings": 8}, "parts": [{"kind": "ingredient", "title": "butter", "data": {"amount": 200, "unit": "g"}}]}'
  "$HB" knowledge page "$EXAMPLES/groceries.html" --shared
  "$HB" knowledge page "$EXAMPLES/recipes.html"
fi
"$HB" link 2>/dev/null
echo "After the passkey: http://localhost:$HOME_BASE_PORT/page"
wait $RUNS
