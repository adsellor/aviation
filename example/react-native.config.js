const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');

module.exports = {
  reactNativePath: path.join(repoRoot, 'node_modules/react-native'),
  dependencies: {
    '@react-native-aviation/core': {
      root: path.join(repoRoot, 'packages/core'),
      platforms: {
        android: null,
      },
    },
    '@react-native-aviation/cast': {
      root: path.join(repoRoot, 'packages/cast'),
      platforms: {
        android: null,
      },
    },
    '@react-native-aviation/ima-ads': {
      root: path.join(repoRoot, 'packages/ima-ads'),
      platforms: {
        android: null,
      },
    },
    '@react-native-aviation/video': {
      root: path.join(repoRoot, 'packages/video'),
      platforms: {
        android: null,
        ios: null,
      },
    },
  },
};
