#!/bin/sh
# Installs FolioDraw for the current user, or updates it:
#   ./install.sh            install
#   ./install.sh --remove   remove the program (your vault and settings stay)
set -eu

data="${XDG_DATA_HOME:-$HOME/.local/share}"
target="$data/foliodraw"
menu="$data/applications/io.github.krkr8.foliodraw.desktop"
link="$HOME/.local/bin/foliodraw"
here="$(dirname "$(readlink -f "$0")")"

if [ "${1:-}" = "--remove" ]; then
  rm -rf "$target"
  rm -f "$menu" "$link"
  echo "FolioDraw is removed. Your vault and settings are still there."
  exit 0
fi

mkdir -p "$data/applications" "$HOME/.local/bin"
rm -rf "$target.new"
cp -r "$here/bundle" "$target.new"
rm -rf "$target.old"
if [ -e "$target" ]; then mv "$target" "$target.old"; fi
mv "$target.new" "$target"
rm -rf "$target.old"
ln -sf "$target/foliodraw.sh" "$link"
cat > "$menu" <<EOF
[Desktop Entry]
Type=Application
Name=FolioDraw
Comment=Whiteboards, notebook pages and PDFs in one app
Exec="$target/foliodraw.sh" %U
Icon=$target/icon.png
Terminal=false
Categories=Graphics;Office;
StartupWMClass=io.github.krkr8.foliodraw
EOF
echo "FolioDraw is installed. Open it from your apps menu, or run: foliodraw"
