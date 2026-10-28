/** @type {import('tailwindcss').Config} */
const v = (name) => `rgb(var(--${name}) / <alpha-value>)`;
export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        paper: v("paper"),
        surface: v("surface"),
        ink: v("ink"),
        muted: v("muted"),
        line: v("line"),
        flare: v("flare"),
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
        sans: ['"Barlow"', "system-ui", "-apple-system", "Segoe UI", "Roboto", "sans-serif"],
        cond: ['"Barlow Condensed"', '"Arial Narrow"', "system-ui", "sans-serif"],
      },
    },
  },
  plugins: [],
};
