// PayPal's checkout buttons, loaded only on a tracking page that can be paid, with the public client
// ID from /api/config. The secret never reaches the browser; our server creates and captures orders.
let loading = null;

export function loadPayPal(clientId, lang = "en") {
  if (!clientId) return Promise.reject(new Error("Payments unavailable"));
  if (window.paypal?.Buttons) return Promise.resolve(window.paypal);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      const locale = lang === "es" ? "es_US" : "en_US";
      s.src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(clientId)}&currency=USD&intent=capture&components=buttons&locale=${locale}`;
      s.async = true;
      s.onload = () => (window.paypal?.Buttons ? resolve(window.paypal) : reject(new Error("PayPal didn't load")));
      s.onerror = () => { loading = null; reject(new Error("PayPal didn't load")); };
      document.head.appendChild(s);
    });
  }
  return loading;
}

export const usd = (cents) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
