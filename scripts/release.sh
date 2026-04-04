#!/bin/bash

set -e

echo "Aviation Release Helper"
echo "======================"
echo ""

# Check working directory status with jj
echo "Checking working directory..."
jj status

# Run tests
echo "Running tests..."
npm test

# Build packages
echo "Building packages..."
npm run build

# Select package to release
echo ""
echo "Which package do you want to release?"
echo "1) @react-native-aviation/core"
echo "2) @react-native-aviation/cast"
echo "3) @react-native-aviation/ima-ads"
echo "4) All packages"
echo ""
read -p "Enter choice [1-4]: " choice

# Select release type
echo ""
echo "Select release type:"
echo "1) Patch (bug fixes)"
echo "2) Minor (new features)"
echo "3) Major (breaking changes)"
echo "4) Prerelease (alpha/beta)"
echo ""
read -p "Enter choice [1-4]: " release_type

case $release_type in
    1) VERSION_TYPE="patch";;
    2) VERSION_TYPE="minor";;
    3) VERSION_TYPE="major";;
    4) VERSION_TYPE="prerelease";;
    *) echo "Invalid choice"; exit 1;;
esac

# Dry run first
echo ""
echo "Performing dry run..."
case $choice in
    1) cd packages/core && release-it $VERSION_TYPE --dry-run;;
    2) cd packages/cast && release-it $VERSION_TYPE --dry-run;;
    3) cd packages/ima-ads && release-it $VERSION_TYPE --dry-run;;
    4) 
        cd packages/core && release-it $VERSION_TYPE --dry-run && cd ../..
        cd packages/cast && release-it $VERSION_TYPE --dry-run && cd ../..
        cd packages/ima-ads && release-it $VERSION_TYPE --dry-run && cd ../..
        ;;
    *) echo "Invalid choice"; exit 1;;
esac

# Confirm release
echo ""
read -p "Do you want to proceed with the release? (y/n): " confirm

if [ "$confirm" != "y" ]; then
    echo "Release cancelled"
    exit 0
fi

# Perform actual release
echo ""
echo "Performing release..."
case $choice in
    1) cd packages/core && release-it $VERSION_TYPE;;
    2) cd packages/cast && release-it $VERSION_TYPE;;
    3) cd packages/ima-ads && release-it $VERSION_TYPE;;
    4) 
        cd packages/core && release-it $VERSION_TYPE && cd ../..
        cd packages/cast && release-it $VERSION_TYPE && cd ../..
        cd packages/ima-ads && release-it $VERSION_TYPE && cd ../..
        ;;
esac

echo ""
echo "Release completed successfully!"
echo ""
echo "Next steps:"
echo "1. Verify the NPM packages are published correctly"
echo "2. Check git tags: git tag -l"
echo "3. Announce the release to the team"