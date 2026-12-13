import {defineTheme} from '@astryxdesign/core/theme';
import {neutralTheme} from '@astryxdesign/theme-neutral/built';

/**
 * ENERGYHUB — Dark Energy Intelligence.
 * Extends the maintained neutral theme; every EnergyHub colour is a semantic
 * token override (never hex in page code). Dark is the primary mode — the app
 * forces `mode="dark"` — but light values are kept coherent.
 */
export const energyhubTheme = defineTheme({
  name: 'energyhub',
  extends: neutralTheme,
  motion: {tempo: 0.9, character: 'crisp'},
  tokens: {
    '--color-accent': ['#0B7A43', '#2BE080'],
    '--color-accent-muted': ['#0B7A4326', '#2BE08033'],
    '--color-on-accent': ['#FFFFFF', '#04150B'],
    '--color-text-accent': ['#0B7A43', '#2BE080'],
    '--color-icon-accent': ['#0B7A43', '#2BE080'],
    '--color-background-body': ['#EDF2EE', '#0A0D0C'],
    '--color-background-surface': ['#FFFFFF', '#101614'],
    '--color-background-card': ['#FFFFFF', '#141B19'],
    '--color-background-muted': ['#0B7A430D', '#2BE08014'],
    '--color-text-primary': ['#0C1A14', '#E9F6EF'],
    '--color-text-secondary': ['#446052', '#9FB8AC'],
    '--color-border': ['#0B7A4326', '#2BE0801F'],
    '--color-border-emphasized': ['#B9CCC2', '#2A3A35'],
    '--color-border-control': ['#6E857A', '#4A6158'],
    '--color-data-categorical-green': ['#0B7A43', '#2BE080'],
    '--color-data-categorical-cyan': ['#0891B2', '#22D3EE'],
    '--color-data-categorical-blue': ['#0070C9', '#38BDF8'],
    '--focus-outline-color': 'var(--color-accent)',
    // Soft, rounded dashboard language: generous corner radii at every scale.
    '--radius-inner': '0.625rem',
    '--radius-element': '1rem',
    '--radius-container': '1.5rem',
    '--radius-page': '2.25rem',
    '--shadow-low': '0 1px 2px light-dark(#0C1A140F, #00000066), 0 6px 20px light-dark(#0C1A140A, #0000004D)',
    '--shadow-med': '0 6px 24px light-dark(#0C1A1414, #000000A6), 0 2px 6px light-dark(#0C1A140F, #00000073)',
    '--shadow-high': '0 18px 48px light-dark(#0C1A141F, #000000CC), 0 6px 16px light-dark(#0C1A1414, #000000A6)',
  },
  components: {
    card: {
      base: {
        borderRadius: 'var(--radius-container)',
        // Discreet depth with a soft lift on hover (dashboard feel).
        boxShadow: 'var(--shadow-low)',
        transition: 'transform 240ms cubic-bezier(0, 0, 0.2, 1), box-shadow 240ms cubic-bezier(0, 0, 0.2, 1), border-color 240ms cubic-bezier(0, 0, 0.2, 1)',
        ':hover': {
          transform: 'translateY(-3px)',
          boxShadow: 'var(--shadow-high)',
        },
      },
    },
    banner: {
      base: {borderRadius: 'var(--radius-container)'},
    },
    'segmented-control': {
      base: {borderRadius: 'var(--radius-full)'},
    },
    'segmented-control-item': {
      base: {borderRadius: 'var(--radius-full)'},
    },
    'badge': {
      base: {borderRadius: 'var(--radius-full)'},
    },
    button: {
      base: {
        ':hover': {transform: 'translateY(-1px)'},
        ':active': {transform: 'translateY(0)'},
      },
    },
    'side-nav-item': {
      base: {
        borderRadius: 'var(--radius-element)',
      },
      selected: {
        backgroundColor: 'var(--color-accent-muted)',
        color: 'var(--color-text-accent)',
      },
    },
  },
});
