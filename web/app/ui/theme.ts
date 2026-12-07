// The one Mantine theme for Tiller, built from tasks/active/_HARNESS/tiller-redesign/DESIGN.md (plan section 2a). Light and
// Dark share every shape and size; only the colour tokens change, through Mantine's colour scheme. The Calm tokens keep
// their names (--ground, --ink, --teal, ...) so a rule that reads them works the same in both schemes.
import { ActionIcon, Button, Input, Kbd, createTheme, localStorageColorSchemeManager, type CSSVariablesResolver, type MantineColorsTuple } from '@mantine/core';

import { COLOR_SCHEME_KEY } from './color-scheme-key';

export { COLOR_SCHEME_KEY };
export const colorSchemeManager = localStorageColorSchemeManager({ key: COLOR_SCHEME_KEY });

const SANS = "Geist, Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
export const MONO = "'Geist Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace";

/** Muted teal: shade 6 is the light accent (#2f7d74), shade 3 the dark one (#6cc0b4). */
const teal: MantineColorsTuple = ['#e8f3f1', '#d2e8e4', '#a6d2ca', '#6cc0b4', '#4fa89c', '#3d9186', '#2f7d74', '#276a62', '#1f5650', '#17433e'];
/** Mantine's dark scale, from the night tokens: ink first, ground at 7 (Mantine's dark body). */
const dark: MantineColorsTuple = ['#ececea', '#b0b0aa', '#8f8f88', '#3e403e', '#2f312f', '#2d2e2d', '#252625', '#191a19', '#1e1f1e', '#141514'];

/** The Calm tokens per scheme (DESIGN.md colors). */
export const TOKENS = {
  light: {
    ground: '#f8f8f6', surface: '#f1f1ee', raised: '#fefefd', sunk: '#e9e9e5', line: '#e2e2dd', 'line-strong': '#cfcfc8',
    ink: '#222220', 'ink-2': '#50504b', 'ink-3': '#6a6a63', teal: '#2f7d74', 'on-teal': '#ffffff', 'teal-soft': 'rgba(47,125,116,.10)',
    orange: '#a9531f', 'orange-soft': 'rgba(169,83,31,.10)', moss: '#56793a', 'moss-soft': 'rgba(86,121,58,.10)', red: '#c44444', land: '#edf3f1',
    'shadow-row': '0 1px 2px rgba(0,0,0,.06)', 'shadow-card': '0 1px 3px rgba(0,0,0,.05)',
    'shadow-float': '0 12px 32px -12px rgba(0,0,0,.22), 0 2px 6px -2px rgba(0,0,0,.08)', 'row-selected': '#fefefd',
  },
  dark: {
    ground: '#191a19', surface: '#1e1f1e', raised: '#252625', sunk: '#2d2e2d', line: '#2f312f', 'line-strong': '#3e403e',
    ink: '#ececea', 'ink-2': '#b0b0aa', 'ink-3': '#8f8f88', teal: '#6cc0b4', 'on-teal': '#141514', 'teal-soft': 'rgba(108,192,180,.13)',
    orange: '#e8945a', 'orange-soft': 'rgba(232,148,90,.12)', moss: '#94c06a', 'moss-soft': 'rgba(148,192,106,.12)', red: '#ee7d7d', land: '#232b29',
    'shadow-row': 'none', 'shadow-card': 'none',
    'shadow-float': '0 16px 40px -12px rgba(0,0,0,.6), 0 2px 6px -2px rgba(0,0,0,.4)', 'row-selected': '#2d2e2d',
  },
} as const;

export const theme = createTheme({
  colors: { teal, dark },
  primaryColor: 'teal',
  primaryShade: { light: 6, dark: 3 },
  autoContrast: true,
  white: '#fefefd',
  black: '#222220',
  fontFamily: SANS,
  fontFamilyMonospace: MONO,
  headings: { fontFamily: SANS, fontWeight: '600' },
  fontSizes: { xs: '11.5px', sm: '12.5px', md: '13px', lg: '15px', xl: '17px' },
  lineHeights: { md: '1.55' },
  // DESIGN.md "rounded": 6px icon, 7px chip, 8px control, 12px card, 14px overlay.
  radius: { xs: '6px', sm: '7px', md: '8px', lg: '12px', xl: '14px' },
  defaultRadius: 'md',
  spacing: { xs: '4px', sm: '6px', md: '8px', lg: '10px', xl: '12px' },
  shadows: {
    xs: '0 1px 2px rgba(0,0,0,.08)',
    sm: '0 1px 3px rgba(0,0,0,.05)',
    md: '0 4px 18px -8px rgba(0,0,0,.12)',
    lg: '0 12px 32px -12px rgba(0,0,0,.22), 0 2px 6px -2px rgba(0,0,0,.08)',
    xl: '0 12px 32px -12px rgba(0,0,0,.22), 0 2px 6px -2px rgba(0,0,0,.08)',
  },
  // The layout tokens, measured from the prototype (spec/prototype-geometry.json): every title-bar, rail, toolbar and form
  // control is 28px (.ib, .btn, select, input); the larger rows (New task, Settings sections) are 32px; a form's control
  // column is one fixed width so labels and controls line up.
  other: { controlHeight: 28, controlHeightLarge: 32, formControlWidth: 240 },
  components: {
    Button: Button.extend({ vars: () => ({ root: { '--button-height': '28px', '--button-fz': '12.5px', '--button-padding-x': '12px', '--button-radius': '8px' } }) }),
    ActionIcon: ActionIcon.extend({ vars: (_theme, props) => ({ root: { '--ai-size': typeof props.size === 'number' ? undefined : '28px', '--ai-radius': '8px' } }) }),
    Input: Input.extend({ vars: () => ({ wrapper: { '--input-height': '28px', '--input-fz': '12.5px', '--input-radius': '8px' } }) }),
    Kbd: Kbd.extend({ vars: () => ({ root: { '--kbd-fz': '11px', '--kbd-padding': '2px 5px' } }) }),
  },
  // Static at rest: no hover or overlay motion (DESIGN.md "Don't animate hover, press or overlay entry").
  respectReducedMotion: true,
  focusRing: 'auto',
});

const tokenVars = (t: Record<string, string>) => Object.fromEntries(Object.entries(t).map(([k, v]) => [`--${k}`, v]));

/** Mantine's own surface variables point at the Calm tokens, and the tokens are defined for each scheme. */
export const resolver: CSSVariablesResolver = () => ({
  variables: {
    '--wash': 'rgba(127,127,127,.08)', '--scrim': 'rgba(0,0,0,.28)', '--sans': SANS, '--serif': SANS, '--mono': MONO,
    '--shadow-pill': '0 1px 2px rgba(0,0,0,.08)',
  },
  light: {
    ...tokenVars(TOKENS.light),
    '--mantine-color-body': TOKENS.light.ground, '--mantine-color-text': TOKENS.light.ink, '--mantine-color-dimmed': TOKENS.light['ink-3'],
    '--mantine-color-default': TOKENS.light.raised, '--mantine-color-default-hover': TOKENS.light.sunk,
    '--mantine-color-default-color': TOKENS.light.ink, '--mantine-color-default-border': TOKENS.light['line-strong'],
    '--mantine-color-placeholder': TOKENS.light['ink-3'],
  },
  dark: {
    ...tokenVars(TOKENS.dark),
    '--mantine-color-body': TOKENS.dark.ground, '--mantine-color-text': TOKENS.dark.ink, '--mantine-color-dimmed': TOKENS.dark['ink-3'],
    '--mantine-color-default': TOKENS.dark.raised, '--mantine-color-default-hover': TOKENS.dark.sunk,
    '--mantine-color-default-color': TOKENS.dark.ink, '--mantine-color-default-border': TOKENS.dark['line-strong'],
    '--mantine-color-placeholder': TOKENS.dark['ink-3'],
    '--mantine-shadow-lg': TOKENS.dark['shadow-float'], '--mantine-shadow-xl': TOKENS.dark['shadow-float'],
    '--mantine-shadow-sm': 'none',
  },
});
