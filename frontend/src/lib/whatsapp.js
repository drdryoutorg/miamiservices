// Opening WhatsApp with a message already written.
//
// The app link (whatsapp://) opens the installed WhatsApp app directly, on phones and on computers
// with WhatsApp Desktop. https://wa.me links go through WhatsApp's website first in many browsers,
// which is the "it opens the website" problem. WhatsApp Web is offered as the fallback for
// computers without the app.

const digitsOf = (phone) => (phone || "").replace(/\D/g, "");

export function whatsappAppUrl(phone, text) {
  return `whatsapp://send?phone=${digitsOf(phone)}&text=${encodeURIComponent(text)}`;
}

export function whatsappWebUrl(phone, text) {
  return `https://web.whatsapp.com/send?phone=${digitsOf(phone)}&text=${encodeURIComponent(text)}`;
}

export function openWhatsApp(phone, text) {
  // A custom-scheme link must be followed in the same tab: new tabs would stay blank.
  window.location.href = whatsappAppUrl(phone, text);
}
