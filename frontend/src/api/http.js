import { ApiError } from "./error";

async function req(method, path, body, isForm = false) {
  const opts = { method, credentials: "same-origin", headers: {} };
  if (body !== undefined) {
    if (isForm) opts.body = body;
    else {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw new ApiError(0, "No connection. Check the internet and try again.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    let msg = data?.detail;
    if (Array.isArray(msg)) msg = msg.map((d) => `${d.loc?.slice(-1)[0] ?? ""}: ${d.msg}`).join(". ");
    throw new ApiError(res.status, msg || `Something went wrong (${res.status}).`);
  }
  return data;
}

const enc = encodeURIComponent;

export const httpApi = {
  // public
  getConfig: () => req("GET", "/api/config"),
  getServices: () => req("GET", "/api/services"),
  checkAddress: (street, zip_code) => req("POST", "/api/address/check", { street, zip_code }),
  createRequest: (data) => req("POST", "/api/requests", data),
  getTracking: (token) => req("GET", `/api/track/${enc(token)}`),
  // auth
  login: (email, password) => req("POST", "/api/auth/login", { email, password }),
  logout: () => req("POST", "/api/auth/logout"),
  me: () => req("GET", "/api/auth/me"),
  // jobs
  listJobs: (params = {}) => req("GET", `/api/jobs?${new URLSearchParams(params)}`),
  getJob: (id) => req("GET", `/api/jobs/${id}`),
  createJob: (data) => req("POST", "/api/jobs", data),
  updateJob: (id, data) => req("PATCH", `/api/jobs/${id}`, data),
  assignJob: (id, technician_id, allow_trade_mismatch = false) =>
    req("POST", `/api/jobs/${id}/assign`, { technician_id, allow_trade_mismatch }),
  unassignJob: (id) => req("POST", `/api/jobs/${id}/unassign`),
  setJobStatus: (id, status, reason) => req("POST", `/api/jobs/${id}/status`, { status, reason }),
  notifyHandled: (id) => req("POST", `/api/jobs/${id}/notify-handled`),
  confirmAddress: (id) => req("POST", `/api/jobs/${id}/address-confirmed`),
  addNote: (id, text) => req("POST", `/api/jobs/${id}/notes`, { text }),
  logWhatsapp: (id, target) => req("POST", `/api/jobs/${id}/whatsapp-log`, { target }),
  // technicians
  listTechnicians: () => req("GET", "/api/technicians"),
  createTechnician: (data) => req("POST", "/api/technicians", data),
  updateTechnician: (id, data) => req("PATCH", `/api/technicians/${id}`, data),
  uploadTechPhoto: (id, file) => {
    const fd = new FormData();
    fd.append("file", file);
    return req("POST", `/api/technicians/${id}/photo`, fd, true);
  },
  regenerateTechLink: (id) => req("POST", `/api/technicians/${id}/link`),
  techPairingCode: (id) => req("POST", `/api/technicians/${id}/pairing-code`),
  addLicense: (techId, data) => req("POST", `/api/technicians/${techId}/licenses`, data),
  updateLicense: (techId, licId, data) => req("PUT", `/api/technicians/${techId}/licenses/${licId}`, data),
  listCompanyLicenses: () => req("GET", "/api/company-licenses"),
  addCompanyLicense: (data) => req("POST", "/api/company-licenses", data),
  updateCompanyLicense: (id, data) => req("PUT", `/api/company-licenses/${id}`, data),
  verifyCompanyLicense: (id) => req("POST", `/api/company-licenses/${id}/verify`, { confirmed: true }),
  deleteCompanyLicense: (id) => req("DELETE", `/api/company-licenses/${id}`),
  addCoverage: (techId, companyLicenseId) => req("POST", `/api/technicians/${techId}/coverage`, { company_license_id: companyLicenseId }),
  removeCoverage: (techId, companyLicenseId) => req("DELETE", `/api/technicians/${techId}/coverage/${companyLicenseId}`),
  addCard: (techId, data) => req("POST", `/api/technicians/${techId}/cards`, data),
  deleteCard: (techId, cardId) => req("DELETE", `/api/technicians/${techId}/cards/${cardId}`),
  deleteJob: (id, password) => req("DELETE", `/api/jobs/${id}`, { password }),
  deleteTechnician: (id, password) => req("DELETE", `/api/technicians/${id}`, { password }),
  verifyLicense: (techId, licId) => req("POST", `/api/technicians/${techId}/licenses/${licId}/verify`, { confirmed: true }),
  techHistory: (techId) => req("GET", `/api/technicians/${techId}/history`),
  deleteLicense: (techId, licId) => req("DELETE", `/api/technicians/${techId}/licenses/${licId}`),
  // technician view
  pairTech: (code) => req("POST", "/api/tech/pair", { code }),
  getTechJobs: (token) => req("GET", `/api/tech/${enc(token)}`),
  techPushSubscribe: (token, sub) => req("POST", `/api/tech/${enc(token)}/push`, sub),
  techPushUnsubscribe: (token, endpoint) => req("DELETE", `/api/tech/${enc(token)}/push`, { endpoint }),
  techPushTest: (token) => req("POST", `/api/tech/${enc(token)}/push/test`),
  pushSubscribe: (sub) => req("POST", "/api/push", sub),
  pushUnsubscribe: (endpoint) => req("DELETE", "/api/push", { endpoint }),
  pushTest: () => req("POST", "/api/push/test"),
  getDispatchSettings: () => req("GET", "/api/dispatch/settings"),
  updateDispatchSettings: (data) => req("PUT", "/api/dispatch/settings", data),
  releaseToAuto: (jobId) => req("POST", `/api/jobs/${jobId}/auto`),
  setTechAvailability: (token, available) => req("POST", `/api/tech/${enc(token)}/availability`, { available }),
  checkPayments: (jobId) => req("POST", `/api/jobs/${jobId}/payments/check`),
  getSignals: () => req("GET", "/api/signals"),
  signalCount: () => req("GET", "/api/signals/count"),
  reviewSignal: (kind, key, note) => req("POST", "/api/signals/review", { kind, key, note }),
  saveFavorite: (token) => req("POST", `/api/track/${enc(token)}/favorite`),
  removeFavorite: (token) => req("DELETE", `/api/track/${enc(token)}/favorite`),
  favoriteLookup: (phone) => req("GET", `/api/favorites/lookup?phone=${encodeURIComponent(phone)}`),
  rateJob: (token, data) => req("POST", `/api/track/${enc(token)}/review`, data),
  listReviews: (show = "all") => req("GET", `/api/reviews?show=${show}`),
  reviewsSummary: () => req("GET", "/api/reviews/summary"),
  reviewsAttention: () => req("GET", "/api/reviews/attention"),
  followUpReview: (id, note) => req("POST", `/api/reviews/${id}/follow-up`, { note }),
  setReviewHidden: (id, hidden) => req("POST", `/api/reviews/${id}/visibility`, { hidden }),
  technicianTips: (id) => req("GET", `/api/technicians/${id}/tips`),
  recordTipPayout: (id, amountUsd, note) => req("POST", `/api/technicians/${id}/tip-payouts`, { amount_usd: amountUsd, note }),
  payOrder: (token) => req("POST", `/api/track/${enc(token)}/pay/order`),
  payCapture: (token, orderId) => req("POST", `/api/track/${enc(token)}/pay/capture`, { order_id: orderId }),
  setJobAmount: (id, amountUsd) => req("PATCH", `/api/jobs/${id}/amount`, { amount_usd: amountUsd }),
  sendTechLocation: (token, pos) => req("POST", `/api/tech/${enc(token)}/location`, pos),
  getLocations: () => req("GET", "/api/locations"),
  setTechJobStatus: (token, jobId, status) => req("POST", `/api/tech/${enc(token)}/jobs/${jobId}/status`, { status }),
};
