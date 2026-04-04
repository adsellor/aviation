// Mock react-native modules for bun test
global.__DEV__ = true;

// Mock react-native completely to avoid Flow type issues
const mockComponent = (name) => {
  const Component = (props) => {
    const React = require('react');
    return React.createElement('div', { ...props, 'data-testid': props.testID });
  };
  Component.displayName = name;
  return Component;
};

// Mock react-native module
const mockReactNative = {
  View: mockComponent('View'),
  Text: mockComponent('Text'),
  StyleSheet: {
    create: (styles) => styles,
  },
  NativeModules: {
    PlaybackEngine: {},
    AudioSession: {},
    CastController: {},
    IMAdsController: {},
  },
  NativeEventEmitter: class MockNativeEventEmitter {
    addListener() {
      return { remove: () => {} };
    }
    removeAllListeners() {}
  },
  Platform: {
    OS: 'ios',
    select: (obj) => obj.ios || obj.default,
  },
  Dimensions: {
    get: () => ({ width: 375, height: 667 }),
    addEventListener: () => {},
    removeEventListener: () => {},
  },
};

// Mock the react-native module
require.cache[require.resolve('react-native')] = {
  exports: mockReactNative,
};