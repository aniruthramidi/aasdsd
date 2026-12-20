export const colors = {
  bg: '#090A0F',
  surface: '#12141D',
  surfaceElevated: '#191C28',
  surfacePressed: '#222638',
  border: '#24293B',
  borderSubtle: 'rgba(255, 255, 255, 0.06)',

  textPrimary: '#F4F6FB',
  textSecondary: '#A3AABF',
  textMuted: '#6E768E',

  accent: '#2EE59D',
  accentMuted: 'rgba(46, 229, 157, 0.14)',
  accentText: '#061A12',
  secondary: '#7C6CFF',
  secondaryMuted: 'rgba(124, 108, 255, 0.16)',
  danger: '#FF5E7E',
  warning: '#FFB547',

  tabBar: 'rgba(12, 14, 21, 0.96)',
  miniPlayer: '#181B28',
  overlay: 'rgba(4, 5, 10, 0.72)',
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
    fontSize: 30,
    lineHeight: 36,
    fontWeight: '700' as const,
    letterSpacing: -0.6,
  },
  title: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '700' as const,
    letterSpacing: -0.4,
  },
  section: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '700' as const,
    letterSpacing: -0.2,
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
