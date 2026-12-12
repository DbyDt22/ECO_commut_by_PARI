// Shared design tokens, pulled from the existing Login/Profile screens so
// every new screen (Module 1 route views, Module 2 booking/fleet screens)
// uses the exact same palette rather than redefining it per-file.
export const colors = {
  background: '#F4FAF7',
  card: '#FFFFFF',
  headerBackground: '#004F46',
  primaryDark: '#00443E',
  primaryMid: '#006052',
  lime: '#8CF000',
  limeBorder: '#9AFF00',
  lightGreen: '#E7F6F1',
  border: '#D8E6DF',
  borderAlt: '#BFD9CF',
  placeholder: '#94A3B8',
  text: '#1B302B',
  subtitle: '#6A8078',
  label: '#6B817A',
  error: '#B83A27',
  errorAlt: '#C53D28',
} as const;

export const gradientColors = ['#00443E', '#006052', '#8CF000'] as const;

export const radii = {
  sm: 10,
  md: 14,
  lg: 20,
  xl: 28,
  pill: 999,
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 14,
  lg: 20,
  xl: 28,
} as const;

export const cardShadow = {
  shadowColor: colors.primaryDark,
  shadowOffset: { width: 0, height: 8 },
  shadowOpacity: 0.1,
  shadowRadius: 18,
  elevation: 5,
} as const;

export const softShadow = {
  shadowColor: colors.primaryDark,
  shadowOffset: { width: 0, height: 4 },
  shadowOpacity: 0.06,
  shadowRadius: 10,
  elevation: 3,
} as const;
