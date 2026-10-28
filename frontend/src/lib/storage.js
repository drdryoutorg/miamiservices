// Browser storage can be unavailable (private mode, embedded viewers). Never let it crash the app.
const memory = {};
export const store = {
  get(key) {
    try { return window.localStorage.getItem(key); } catch { return memory[key] ?? null; }
  },
  set(key, value) {
    try { window.localStorage.setItem(key, value); } catch { memory[key] = value; }
  },
  remove(key) {
    try { window.localStorage.removeItem(key); } catch { delete memory[key]; }
  },
};
