import React from 'react';
import { Text as RNText, type TextProps as RNTextProps, type TextStyle } from 'react-native';
import { fontFamily, monoFamily, useTheme, type FontWeight, type ThemeColors } from '@/theme';
import { useThemeStore } from '@/store/themeStore';

export interface TextProps extends RNTextProps {
  weight?: FontWeight;
  size?: number;
  /** Theme colour token name. Defaults to textMain. */
  color?: keyof ThemeColors;
  /** JetBrains Mono for numbers, OTP and receipts. */
  mono?: boolean;
  align?: TextStyle['textAlign'];
  /** Unitless CSS-style line-height ratio (not rounded; fractional dp are valid). */
  lineHeightRatio?: number;
  /** Absolute line height in dp. Wins over lineHeightRatio. */
  lineHeight?: number;
  /** CSS letter-spacing in px (== dp). */
  letterSpacing?: number;
}

/**
 * Launch legibility rule: nothing below 12 sp, and the 12-14 sp body sizes the screens ask for are lifted by 1 sp (so 13 reads as 14, 14 as 15).
 * Headings (15+) are left as designed. One place, so every customer, agent and manager screen follows it.
 */
export function legibleSize(size: number): number {
  if (size < 12) return 12;
  return size <= 14 ? size + 1 : size;
}

/** App text: theme colour tokens + the right font face for the current language. */
export function Text({
  weight = 400,
  size = 13,
  color = 'textMain',
  mono = false,
  align,
  lineHeightRatio,
  lineHeight,
  letterSpacing,
  style,
  ...rest
}: TextProps) {
  const theme = useTheme();
  const lang = useThemeStore((s) => s.language);
  const family = mono ? monoFamily(weight) : fontFamily(weight, lang);
  const px = legibleSize(size);
  return (
    <RNText
      {...rest}
      style={[
        {
          fontFamily: family,
          fontSize: px,
          color: theme.colors[color],
          textAlign: align,
          lineHeight: lineHeight ?? (lineHeightRatio ? px * lineHeightRatio : undefined),
          letterSpacing,
          // Android adds font padding that makes Tamil/Sinhala glyphs clip.
          includeFontPadding: false,
        },
        style,
      ]}
    />
  );
}

/** Body font family (current language) for raw TextInputs that sit outside <Text>. */
export function useBodyFont(weight: FontWeight = 400): string {
  const lang = useThemeStore((s) => s.language);
  return fontFamily(weight, lang);
}
