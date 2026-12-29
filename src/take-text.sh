#!/bin/sh
# Claude Code opens what stands in its box in "the editor". This is that editor: it hands the exact
# text over and leaves the box empty.
cp "$1" "$HOME_BASE_TEXT.new" && : > "$1" && mv "$HOME_BASE_TEXT.new" "$HOME_BASE_TEXT"
