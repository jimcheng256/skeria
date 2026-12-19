#!/bin/sh
# Install dist/ske into a folder, by default ~/.local/bin.
set -eu
built=$(dirname "$0")/../dist/ske
# Again, because building takes a while and this can be run on its own.
sh "$(dirname "$0")/check-stopped.sh"
folder=${1:-"$HOME/.local/bin"}
# npm runs this in the project folder, but a relative path means the caller's.
case $folder in
  /*) ;;
  *) folder=${INIT_CWD:-$PWD}/$folder ;;
esac
target=$folder/ske
if [ -d "$target" ]; then
  echo "install: $target is a folder" >&2
  exit 1
fi

mkdir -p "$folder"
# Replace it in one step, so that a half-copied program can never be run.
partial=$folder/.ske.$$
trap 'rm -f "$partial"' EXIT
cp "$built" "$partial"
chmod 755 "$partial"
mv -f "$partial" "$target"
echo "installed $target, version $("$target" version)"

case :$PATH: in
  *":$folder:"*) ;;
  *) echo "Add $folder to your PATH to run it as \"ske\"." ;;
esac
