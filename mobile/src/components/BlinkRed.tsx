import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { radii, useTheme } from '@/theme';

/**
 * A card that blinks red while `active` (a member with an unpaid due). A red outline stays on at all times so the state is readable without motion;
 * the soft red wash pulses unless the phone asks for reduced motion. The overlay never takes touches.
 */
export function BlinkRed({ active, children, style, testID }: { active: boolean; children: React.ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  const theme = useTheme();
  const pulse = useRef(new Animated.Value(0)).current;
  const [still, setStill] = useState(false);
  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((v) => { if (live) setStill(!!v); }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!active || still) { pulse.setValue(active ? 0.5 : 0); return undefined; }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 650, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0.1, duration: 650, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [active, still, pulse]);
  return (
    <View testID={testID} style={[{ borderRadius: radii.lg, overflow: 'hidden' }, active ? { borderWidth: 2, borderColor: theme.colors.error } : null, style]}>
      {children}
      {active ? <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.error, opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0, 0.16] }) }]} /> : null}
    </View>
  );
}
