// The dashboard's theme. After an edit, rebuild tyche.css and tyche.js:
//   npx @astryxdesign/cli@0.7.21 theme build frontend/src/theme/tyche.ts
// The server's security policy blocks styles added at runtime, so the page needs the built files.
// For the same reason layers.css holds the rules that Astryx would add for tooltips; dashboard.html
// tells it they are there. After an Astryx update, write it again from the frontend folder:
//   node -e "import('../node_modules/@astryxdesign/core/dist/Layer/layerSlideRules.js').then((m) => fs.writeFileSync('src/theme/layers.css', m.slideRulesCss()))"
import { defineTheme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral";

export const colorModes = ["dark"];

export const tycheTheme = defineTheme({
  name: "tyche",
  extends: neutralTheme,
  typography: {
    scale: { base: 16, ratio: 1.2 },
    body: { family: "Plus Jakarta Sans Variable", fallbacks: "system-ui, sans-serif" },
    heading: { family: "Plus Jakarta Sans Variable", fallbacks: "system-ui, sans-serif", weights: { 1: "bold", 2: "bold", 3: "bold" } },
  },
  tokens: {
    // Astryx paints the menu in "body" and the page in "surface".
    "--color-background-body": "#1d1a1b",
    "--color-background-surface": "#141213",
    "--color-background-card": "#1d1a1b",
    "--color-background-popover": "#262223",
    "--color-background-muted": "#ffffff0a",
    "--color-background-inverted": "#f6f1ee",
    "--color-text-primary": "#f6f1ee",
    "--color-text-secondary": "#b9aeaa",
    "--color-text-disabled": "#7d7471",
    "--color-icon-primary": "#f6f1ee",
    "--color-icon-secondary": "#b9aeaa",
    "--color-border": "#ffffff1f",
    "--color-border-emphasized": "#ffffff3d",
    "--color-border-control": "#8f8581",
    "--color-track": "#ffffff24",
    // Red is money in the treasury, gold is money on other chains.
    "--color-accent": "#ff5a36",
    "--color-accent-muted": "#ff5a3633",
    "--color-on-accent": "#160503",
    "--color-text-accent": "#ff8a6b",
    "--color-icon-accent": "#ff8a6b",
    "--color-warning": "#ffc14d",
    "--color-on-warning": "#160503",
    "--color-text-warning": "#ffc14d",
    "--color-warning-muted": "#ffc14d26",
    "--color-on-warning-muted": "#ffd88f",
    "--color-success": "#7fd6a3",
    "--color-on-success": "#07180e",
    "--color-text-success": "#7fd6a3",
    // Pink, so an error never looks like money in the treasury.
    "--color-error": "#ff9db4",
    "--color-on-error": "#2a0610",
    "--color-text-error": "#ff9db4",
    "--color-error-muted": "#ff9db426",
    "--color-on-error-muted": "#ffc2d0",
    // Frozen, like the vault when it goes cold.
    "--color-info": "#a8cbe3",
    "--color-on-info": "#08151e",
    "--color-text-info": "#a8cbe3",
    "--color-info-muted": "#a8cbe326",
    "--color-on-info-muted": "#cfe3f1",
    "--size-element-sm": "36px",
    "--size-element-md": "44px",
    "--size-element-lg": "48px",
    "--radius-inner": "8px",
    "--radius-element": "10px",
    "--radius-container": "16px",
  },
  components: {
    button: { base: { borderRadius: "9999px", paddingInline: "20px", fontWeight: "600" } },
    dialog: { base: { backgroundColor: "#1d1a1b" } },
    // A short page ends before the window does. What is left has the colour of the page.
    "app-shell": { base: { backgroundColor: "#141213" } },
    "app-shell-header": { base: { backgroundColor: "#1d1a1b" } },
    "app-shell-sidenav": { base: { backgroundColor: "#1d1a1b" } },
  },
});
