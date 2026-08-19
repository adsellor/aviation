const path = require('node:path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

const root = path.resolve(__dirname, '..');
const config = getDefaultConfig(__dirname);

// Serve THIS monorepo's workspace packages from their TypeScript src/ so edits
// take effect without a rebuild. Scoped to our own packages only — third-party
// deps (e.g. react-native-nitro-modules, which ships a raw `src` entry that is
// NOT meant to be consumed directly) keep their normal compiled entry points.
const workspaceSources = {
  '@react-native-aviation/core': path.join(root, 'packages/core/src/index.tsx'),
  '@react-native-aviation/video': path.join(root, 'packages/video/src/index.ts'),
  '@react-native-aviation/cast': path.join(root, 'packages/cast/src/index.ts'),
  '@react-native-aviation/ima-ads': path.join(
    root,
    'packages/ima-ads/src/index.ts'
  ),
};

module.exports = mergeConfig(config, {
  projectRoot: __dirname,
  watchFolders: [root],
  resolver: {
    resolveRequest: (context, moduleName, platform) => {
      const src = workspaceSources[moduleName];
      if (src) {
        return { type: 'sourceFile', filePath: src };
      }
      return context.resolveRequest(context, moduleName, platform);
    },
    nodeModulesPaths: [
      path.join(__dirname, 'node_modules'),
      path.join(root, 'node_modules'),
    ],
    extraNodeModules: {
      react: path.join(root, 'node_modules/react'),
      'react-native': path.join(root, 'node_modules/react-native'),
      'react-native-nitro-modules': path.join(
        root,
        'node_modules/react-native-nitro-modules'
      ),
    },
  },
});
