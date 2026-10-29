/** @type {import('tailwindcss').Config} */
// The whole look lives here and in class names: no hand-written CSS.
// Colors are variables so one class (bg-paper, text-ink…) works in light and dark mode.
import plugin from "tailwindcss/plugin";

const v = (name) => `rgb(var(--${name}) / <alpha-value>)`;
const ease = "cubic-bezier(0.2, 0.8, 0.2, 1)";

// Each color has one job: amber = act, red = emergency/new, aqua = moving, asphalt = structure.
const light = {
  "--paper": "245 246 248", //   page background
  "--surface": "255 255 255", // tickets, sheets, inputs
  "--ink": "23 27 33", //        asphalt text
  "--muted": "92 100 112",
  "--line": "226 229 234",
  "--flare": "217 45 32", //     rescue red
  "--signal": "255 184 28", //   hi-vis amber (always with asphalt text)
  "--tide": "10 132 138", //     Biscayne aqua
  "--night": "23 27 33", //      asphalt panels
  "--danger": "185 28 28",
  "--st-new": "217 45 32",
  "--st-assigned": "37 87 167",
  "--st-en_route": "10 132 138",
  "--st-arrived": "168 108 0",
  "--st-done": "34 120 72",
  "--st-cancelled": "112 120 130",
};
// The night shift: asphalt surfaces, the same signal colors slightly brighter.
const dark = {
  "--paper": "18 21 26",
  "--surface": "27 31 38",
  "--ink": "236 239 242",
  "--muted": "154 163 174",
  "--line": "50 57 66",
  "--flare": "255 96 82",
  "--signal": "255 196 61",
  "--tide": "64 196 201",
  "--night": "15 18 22",
  "--danger": "255 112 112",
  "--st-new": "255 96 82",
  "--st-assigned": "120 162 236",
  "--st-en_route": "64 196 201",
  "--st-arrived": "240 176 64",
  "--st-done": "92 200 132",
  "--st-cancelled": "150 160 170",
};

export default {
  content: ["./index.html", "./tests.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        paper: v("paper"),
        surface: v("surface"),
        ink: v("ink"),
        muted: v("muted"),
        line: v("line"),
        flare: v("flare"),
        signal: v("signal"),
        tide: v("tide"),
        night: v("night"),
        danger: v("danger"),
        "st-new": v("st-new"),
        "st-assigned": v("st-assigned"),
        "st-en_route": v("st-en_route"),
        "st-arrived": v("st-arrived"),
        "st-done": v("st-done"),
        "st-cancelled": v("st-cancelled"),
      },
      fontFamily: {
        // Public Sans: designed for US government public-service sites. Plain, readable, trustworthy.
        sans: ['"Public Sans"', "system-ui", "-apple-system", "Segoe UI", "Roboto", "sans-serif"],
      },
      // One easing curve for every interaction.
      transitionTimingFunction: { snap: ease },
      keyframes: {
        live: { "0%": { boxShadow: "0 0 0 0 rgb(var(--flare) / 0.55)" }, "80%, 100%": { boxShadow: "0 0 0 10px rgb(var(--flare) / 0)" } },
        arrive: { from: { backgroundColor: "rgb(var(--signal) / 0.25)" }, to: { backgroundColor: "rgb(var(--surface))" } },
        "sheet-in": { from: { opacity: "0", transform: "translateY(18px)" }, to: { opacity: "1", transform: "none" } },
        "side-in": { from: { opacity: "0.6", transform: "translateX(28px)" }, to: { opacity: "1", transform: "none" } },
        "fade-in": { from: { opacity: "0" }, to: { opacity: "1" } },
      },
      animation: {
        live: "live 2s ease-out infinite",
        arrive: "arrive 3s ease-out",
        "sheet-in": `sheet-in 0.26s ${ease}`,
        "side-in": `side-in 0.28s ${ease}`,
        "fade-in": `fade-in 0.2s ${ease}`,
      },
    },
  },
  plugins: [
    plugin(({ addBase, addUtilities }) => {
      addUtilities({
        // A tab strip scrolls sideways when it doesn't fit, but the scrollbar is only noise.
        // Hiding it also removes the vertical one the browser adds alongside it: asking for
        // overflow on one axis makes the other "auto" too, and the tabs sit 1px proud of the
        // strip, which is enough to draw arrows next to them.
        ".no-scrollbar": { scrollbarWidth: "none", msOverflowStyle: "none" },
        ".no-scrollbar::-webkit-scrollbar": { display: "none" },
      });
      addBase({
        ":root": { ...light, colorScheme: "light" },
        "@media (prefers-color-scheme: dark)": {
          ':root:not([data-theme="light"])': { ...dark, colorScheme: "dark" },
        },
        ':root[data-theme="dark"]': { ...dark, colorScheme: "dark" },
        ":focus-visible": { outline: "2px solid rgb(var(--tide))", outlineOffset: "2px" },
      });
    }),
  ],
};
