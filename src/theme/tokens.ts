export const colors = {
  bg: '#0A0E0B',
  surface: 'rgba(255,255,255,0.07)',
  surfaceElevated: 'rgba(255,255,255,0.11)',
  surfacePressed: 'rgba(255,255,255,0.16)',
  border: 'rgba(255,255,255,0.16)',
  borderSubtle: 'rgba(255, 255, 255, 0.10)',

  textPrimary: '#FFFFFF',
  textSecondary: 'rgba(235, 235, 245, 0.65)',
  textMuted: 'rgba(235, 235, 245, 0.45)',

  // Tunely green accent, retained across the glass redesign.
  accent: '#1DB954',
  accentMuted: 'rgba(29, 185, 84, 0.18)',
  accentText: '#04150A',
  secondary: '#BF5AF2',
  secondaryMuted: 'rgba(191, 90, 242, 0.16)',
  danger: '#FF453A',
  warning: '#FF9F0A',

  tabBar: 'rgba(18, 24, 20, 0.72)',
  miniPlayer: 'rgba(24, 32, 27, 0.78)',
  overlay: 'rgba(0, 0, 0, 0.72)',
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
} as const;

export const radii = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  glass: 28,
  pill: 999,
} as const;

export const typography = {
  hero: {
    fontSize: 34,
    lineHeight: 40,
    fontWeight: '800' as const,
    letterSpacing: -0.8,
  },
  title: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '700' as const,
    letterSpacing: -0.4,
  },
  section: {
    fontSize: 21,
    lineHeight: 26,
    fontWeight: '700' as const,
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '600' as const,
  },
  body: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '400' as const,
  },
  caption: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500' as const,
  },
  micro: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600' as const,
    letterSpacing: 0.3,
  },
} as const;

/** Original Liquid-Glass-inspired surface tokens for Tunely. */
export const glass = {
  fill: 'rgba(255, 255, 255, 0.08)',
  fillStrong: 'rgba(255, 255, 255, 0.13)',
  fillSoft: 'rgba(255, 255, 255, 0.05)',
  border: 'rgba(255, 255, 255, 0.18)',
  borderSoft: 'rgba(255, 255, 255, 0.11)',
  highlight: 'rgba(255, 255, 255, 0.28)',
  shadow: '#000000',
  blurIntensity: 42,
} as const;
