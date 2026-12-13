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
    '--shadow-low': '0 1px 2px light-dark(#0C1A1414, #00000080)',
    '--shadow-med': '0 4px 16px light-dark(#0C1A141A, #00000099)',
    '--shadow-high': '0 12px 32px light-dark(#0C1A1426, #000000B3)',
  },
  components: {
    card: {
      base: {
        borderRadius: 'var(--radius-container)',
        // Discreet depth for energy cards (per identity spec).
        boxShadow: 'var(--shadow-low)',
      },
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
