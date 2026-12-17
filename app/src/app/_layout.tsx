import { PowerSyncContext } from '@powersync/react-native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';

import { db, startSync } from '../lib/powersync';

export default function RootLayout() {
  useEffect(startSync, []);
  return (
    <PowerSyncContext.Provider value={db}>
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerShown: false }} />
    </PowerSyncContext.Provider>
  );
}
