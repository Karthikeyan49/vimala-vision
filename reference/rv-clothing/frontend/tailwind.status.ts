import colors from "tailwindcss/colors";
import plugin from "tailwindcss/plugin";

/** Tints and shades of the brand navy (#2e3192), in Tailwind's steps. */
export const navy = {
  50: "#f1f1fb", 100: "#e2e3f6", 200: "#c6c8ec", 300: "#a3a6e0", 400: "#8d91e4", 500: "#4f53c0",
  600: "#2e3192", 700: "#2a2d85", 800: "#23266f", 900: "#1c1f59", 950: "#12143b",
};
/** Tailwind's own steps, with the sky blue replaced by the navy. */
const stepsOf = (hue: Hue) => (hue === "sky" ? navy : colors[hue]);

/**
 * The raw palette (bg-amber-50, border-red-200, text-emerald-700…) made to follow the theme.
 *
 * Screens use these steps for a pale box, its border and its dark text. In dark mode the same class
 * gives a deep tint, a quiet border and light text. Only those steps change: solid fills (500–600)
 * and the light text steps used by `dark:` classes stay as they are.
 */
const HUES = ["slate", "gray", "zinc", "neutral", "stone", "red", "orange", "amber", "yellow", "lime", "green", "emerald", "teal", "cyan", "sky", "blue", "indigo", "violet", "purple", "fuchsia", "pink", "rose"] as const;
type Hue = (typeof HUES)[number];
type Step = 50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900 | 950;

/** How much of the hue's 500 is mixed into the dark card. */
const BACKGROUND: Partial<Record<Step, number>> = { 50: 0.13, 100: 0.21, 200: 0.31 };
const BORDER: Partial<Record<Step, number>> = { 100: 0.27, 200: 0.36, 300: 0.48 };
/** The step that is read in its place on a dark card. */
const TEXT: Partial<Record<Step, Step>> = { 500: 400, 600: 400, 700: 300, 800: 200, 900: 200, 950: 100 };
const DARK_CARD = [21, 30, 50]; // --card in .dark

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const tint = (hex: string, share: number) => rgb(hex).map((c, i) => Math.round(c * share + DARK_CARD[i] * (1 - share)));

const light: Record<string, string> = {};
const dark: Record<string, string> = {};

function scale(kind: string, steps: Step[], inDark: (hue: Hue, step: Step) => number[]) {
  const out: Record<string, Record<string, string>> = {};
  for (const hue of HUES) {
    out[hue] = {};
    for (const step of steps) {
      const name = `--${kind}-${hue}-${step}`;
      light[name] = rgb(stepsOf(hue)[step]).join(" ");
      dark[name] = inDark(hue, step).join(" ");
      out[hue][step] = `rgb(var(${name}) / <alpha-value>)`;
    }
  }
  return out;
}

const steps = (map: object) => Object.keys(map).map(Number) as Step[];
export const status = {
  background: scale("sb", steps(BACKGROUND), (h, s) => tint(stepsOf(h)[500], BACKGROUND[s]!)),
  border: scale("sl", steps(BORDER), (h, s) => tint(stepsOf(h)[500], BORDER[s]!)),
  text: scale("st", steps(TEXT), (h, s) => rgb(stepsOf(h)[TEXT[s]!])),
};

export const statusPlugin = plugin(({ addBase }) => {
  addBase({ ":root, .paper": light, "@media screen": { ".dark": dark } });
});
