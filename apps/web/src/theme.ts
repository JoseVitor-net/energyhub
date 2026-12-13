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
  motion: {tempo: 0.85, character: 'crisp'},
  tokens: {
    // The lime of the EnergyHub mark. Dark mode is the product's real face.
    '--color-accent': ['#4D7C0F', '#B7F84A'],
    '--color-accent-muted': ['#4D7C0F26', '#B7F84A21'],
    '--color-on-accent': ['#FFFFFF', '#0A1206'],
    '--color-text-accent': ['#3F6212', '#CCFA72'],
    '--color-icon-accent': ['#4D7C0F', '#B7F84A'],
    '--color-background-body': ['#EDF2EE', '#070A08'],
    '--color-background-surface': ['#FFFFFF', '#0D1310'],
    '--color-background-card': ['#FFFFFF', '#121A16'],
    '--color-background-popover': ['#FFFFFF', '#151E19'],
    '--color-background-muted': ['#4D7C0F0D', '#B7F84A12'],
    '--color-text-primary': ['#0C1A14', '#F0FAF2'],
    '--color-text-secondary': ['#446052', '#9CB6A7'],
    '--color-border': ['#4D7C0F26', '#B7F84A1C'],
    '--color-border-emphasized': ['#B9CCC2', '#30443A'],
    '--color-border-control': ['#6E857A', '#3F5A4C'],
    '--color-data-categorical-green': ['#4D7C0F', '#B7F84A'],
    '--color-data-categorical-cyan': ['#0891B2', '#22D3EE'],
    '--color-data-categorical-blue': ['#0070C9', '#38BDF8'],
    '--focus-outline-color': 'var(--color-accent)',
    // Soft, rounded dashboard language: generous corner radii at every scale.
    '--radius-inner': '0.625rem',
    '--radius-element': '1rem',
    '--radius-container': '1.5rem',
    '--radius-page': '2.25rem',
    '--shadow-low': '0 1px 2px light-dark(#0C1A140F, #00000073), 0 10px 30px light-dark(#0C1A140A, #00000059)',
    '--shadow-med': '0 8px 32px light-dark(#0C1A1414, #000000B3), 0 2px 8px light-dark(#0C1A140F, #00000080)',
    '--shadow-high': '0 24px 64px light-dark(#0C1A141F, #000000D9), 0 8px 20px light-dark(#0C1A1414, #000000B3)',
  },
  components: {
    card: {
      base: {
        borderRadius: 'var(--radius-container)',
        // Depth without pretending every card is clickable: the lift is added
        // only to interactive metric tiles (see index.css `.eh-tile`).
        boxShadow: 'var(--shadow-low)',
        transition: 'box-shadow 240ms cubic-bezier(0, 0, 0.2, 1), border-color 240ms cubic-bezier(0, 0, 0.2, 1)',
        ':hover': {
          boxShadow: 'var(--shadow-med)',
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
        transition: 'background-color 160ms ease, color 160ms ease, box-shadow 160ms ease',
      },
      selected: {
        backgroundColor: 'var(--color-accent-muted)',
        color: 'var(--color-text-accent)',
        boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--color-accent) 26%, transparent)',
      },
    },
  },
});
