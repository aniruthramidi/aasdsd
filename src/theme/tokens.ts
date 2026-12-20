export const colors = {
  bg: '#000000',
  surface: '#1C1C1E',
  surfaceElevated: '#2C2C2E',
  surfacePressed: '#3A3A3C',
  border: '#38383A',
  borderSubtle: 'rgba(255, 255, 255, 0.10)',

  textPrimary: '#FFFFFF',
  textSecondary: 'rgba(235, 235, 245, 0.65)',
  textMuted: 'rgba(235, 235, 245, 0.45)',

  // Apple-style: white primary actions, system blue accent (no green).
  accent: '#0A84FF',
  accentMuted: 'rgba(10, 132, 255, 0.16)',
  accentText: '#FFFFFF',
  secondary: '#BF5AF2',
  secondaryMuted: 'rgba(191, 90, 242, 0.16)',
  danger: '#FF453A',
  warning: '#FF9F0A',

  tabBar: 'rgba(28, 28, 30, 0.92)',
  miniPlayer: 'rgba(44, 44, 46, 0.95)',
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
  xl: 22,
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
