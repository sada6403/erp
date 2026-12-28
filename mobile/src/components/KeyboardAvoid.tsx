import React from 'react';
import { KeyboardAvoidingView, type StyleProp, type ViewStyle } from 'react-native';

/**
 * Keeps the focused input above the on-screen keyboard. Android 15+ draws edge-to-edge and no longer resizes the window
 * for the keyboard, so a plain ScrollView leaves the typed text hidden behind it (login screen bug). Wrap a screen's
 * ScrollView (not the other way round) so the scroll area itself shrinks and the focused field scrolls into view.
 */
export function KeyboardAvoid({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <KeyboardAvoidingView behavior="padding" style={[{ flex: 1 }, style]}>
      {children}
    </KeyboardAvoidingView>
  );
}
