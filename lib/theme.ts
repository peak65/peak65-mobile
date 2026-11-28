export const Colors = {
  background:      '#080808',
  card:            '#111111',
  nested:          '#1a1a1a',
  border:          'rgba(255,255,255,0.08)',
  textPrimary:     '#f0ede8',
  textSecondary:   '#8a877f',
  accent:          '#e8ff47',
  green:           '#00d4aa',
  yellow:          '#e8ff47',
  red:             '#ff3b3b',
  backgroundWarm:  'rgba(232,255,71,0.025)' as const,
  backgroundCool:  'rgba(100,160,255,0.018)' as const,
  accentDim:       'rgba(232,255,71,0.15)' as const,
  cardElevated:    '#161616' as const,
  surface:         '#0d0d0d' as const,
} as const;

export const Timing = {
  micro: 80,
  fast: 150,
  normal: 250,
  slow: 400,
} as const;

export const Fonts = {
  metric:      'BarlowCondensed_700Bold',
  metricHeavy: 'BarlowCondensed_900Black',
} as const;

// The left rule that binds a group's movements together - circuit, EMOM, AMRAP, For
// Time, superset - under its header. First drawn in the coach view (detailGroup), now
// shared so the Program tab and Home draw the same rule.
export const GroupRule = {
  paddingLeft: 8,
  borderLeftWidth: 2,
  borderLeftColor: '#2a2a2a',
} as const;

export function scoreColor(score: number): string {
  if (score >= 70) return Colors.green;
  if (score >= 40) return Colors.yellow;
  return Colors.red;
}
