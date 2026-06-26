#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

PACKAGES=(
  "core:packages/core"
  "video:packages/video"
  "cast:packages/cast"
  "ima-ads:packages/ima-ads"
)

release_package() {
  local package_name="$1"
  local package_dir="$2"
  local version_type="$3"
  local mode="$4"

  if [[ "$package_name" != "core" ]]; then
    bun run --cwd "$ROOT_DIR/packages/core" build
  fi

  if [[ "$mode" == "dry" ]]; then
    (cd "$ROOT_DIR/$package_dir" && bunx release-it "$version_type" --dry-run)
  else
    (cd "$ROOT_DIR/$package_dir" && bunx release-it "$version_type")
  fi
}

echo "Aviation Release Helper"
echo "======================="
echo

cd "$ROOT_DIR"

if [[ -n "$(git status --short)" ]]; then
  echo "Working tree is not clean. Commit or stash changes before releasing."
  git status --short
  exit 1
fi

echo "Running validation..."
bun install --frozen-lockfile
bun run typecheck
bun test
bun run lint
bun run knip
bun run build

echo
echo "Which package do you want to release?"
echo "1) @react-native-aviation/core"
echo "2) @react-native-aviation/video"
echo "3) @react-native-aviation/cast"
echo "4) @react-native-aviation/ima-ads"
echo "5) All packages"
echo
read -r -p "Enter choice [1-5]: " choice

echo
echo "Select release type:"
echo "1) Patch"
echo "2) Minor"
echo "3) Major"
echo "4) Prerelease"
echo
read -r -p "Enter choice [1-4]: " release_type

case "$release_type" in
  1) VERSION_TYPE="patch" ;;
  2) VERSION_TYPE="minor" ;;
  3) VERSION_TYPE="major" ;;
  4) VERSION_TYPE="prerelease" ;;
  *) echo "Invalid release type"; exit 1 ;;
esac

case "$choice" in
  1) SELECTED_PACKAGES=("${PACKAGES[0]}") ;;
  2) SELECTED_PACKAGES=("${PACKAGES[1]}") ;;
  3) SELECTED_PACKAGES=("${PACKAGES[2]}") ;;
  4) SELECTED_PACKAGES=("${PACKAGES[3]}") ;;
  5) SELECTED_PACKAGES=("${PACKAGES[@]}") ;;
  *) echo "Invalid package choice"; exit 1 ;;
esac

echo
echo "Performing dry run..."
for entry in "${SELECTED_PACKAGES[@]}"; do
  IFS=":" read -r package_name package_dir <<< "$entry"
  release_package "$package_name" "$package_dir" "$VERSION_TYPE" dry
done

echo
read -r -p "Proceed with the release? (y/n): " confirm

if [[ "$confirm" != "y" ]]; then
  echo "Release cancelled"
  exit 0
fi

echo
echo "Performing release..."
for entry in "${SELECTED_PACKAGES[@]}"; do
  IFS=":" read -r package_name package_dir <<< "$entry"
  release_package "$package_name" "$package_dir" "$VERSION_TYPE" release
done

echo
echo "Release completed."
