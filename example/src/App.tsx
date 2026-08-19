import { Component, Suspense, use, type ReactNode } from 'react';
import { StatusBar, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  AviationProvider,
  type AviationPlayer,
} from '@react-native-aviation/core';
import { player } from './aviation';
import { PlayerExperience } from './PlayerExperience';
import { LoadingScreen } from './ui/components';
import { formatError } from './lib/format';
import { styles } from './styles';

class SetupBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <SafeAreaView style={styles.safeArea}>
          <StatusBar barStyle="light-content" />
          <View style={styles.loading}>
            <Text style={styles.errorTitle}>Aviation setup failed</Text>
            <Text style={styles.errorBody}>
              {formatError(this.state.error)}
            </Text>
          </View>
        </SafeAreaView>
      );
    }
    return this.props.children;
  }
}

function PlayerGate(): React.JSX.Element {
  const resolved: AviationPlayer = use(player);
  return (
    <AviationProvider player={resolved}>
      <PlayerExperience />
    </AviationProvider>
  );
}

export default function App(): React.JSX.Element {
  return (
    <SetupBoundary>
      <Suspense
        fallback={<LoadingScreen message="Preparing Aviation player" />}
      >
        <PlayerGate />
      </Suspense>
    </SetupBoundary>
  );
}
