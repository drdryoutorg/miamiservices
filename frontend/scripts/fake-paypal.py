"""Stand-in for PayPal's REST API (OAuth, Orders v2) for end-to-end tests without internet.

    python3 scripts/fake-paypal.py 8766
    PAYPAL_API_BASE=http://127.0.0.1:8766  PAYPAL_TEST_CLIENT_ID=fake-client  PAYPAL_TEST_SECRET=fake-secret

Never point a real server at this.
"""
import base64
import json
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer

ORDERS, PAID, CAPTURE_STATE, REFUNDS = {}, set(), {}, {}


class H(BaseHTTPRequestHandler):
    def _send(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(n) if n else b""

    def _order(self, oid):
        o = ORDERS[oid]
        return {"id": oid, "status": o["status"], "payer": {"email_address": "buyer@example.com"},
                "purchase_units": [{**o["unit"], "payments": {"captures": [{"id": f"CAP-{oid}", "status": "COMPLETED",
                                    "amount": o["unit"]["amount"], "custom_id": o["unit"]["custom_id"]}],
                                    "refunds": REFUNDS.get(oid, [])}}]}

    def do_POST(self):  # noqa: N802
        raw = self._body()
        if self.path.startswith("/_test/refund/"):      # test only: refund on PayPal's side, send no webhook
            from urllib.parse import parse_qs, urlparse
            u = urlparse(self.path)
            cap = u.path.rsplit("/", 1)[1]
            q = parse_qs(u.query)
            oid = cap.replace("CAP-", "", 1)
            paid = ORDERS[oid]["unit"]["amount"]["value"] if oid in ORDERS else "0"
            value = q.get("amount", [paid])[0]
            rid = q.get("id", [f"REF-{len(REFUNDS.get(oid, [])) + 1}"])[0]
            refund = {"id": rid, "status": "COMPLETED", "create_time": "2026-11-08T05:00:00Z",
                      "amount": {"currency_code": "USD", "value": value}}
            REFUNDS.setdefault(oid, []).append(refund)
            total = sum(float(r["amount"]["value"]) for r in REFUNDS[oid])
            CAPTURE_STATE[cap] = "REFUNDED" if total >= float(paid) - 0.001 else "PARTIALLY_REFUNDED"
            return self._send(200, refund)
        if self.path == "/v1/notifications/verify-webhook-signature":
            return self._send(200, {"verification_status": "SUCCESS"})
        if self.path == "/v1/oauth2/token":
            user = base64.b64decode(self.headers.get("Authorization", "Basic ").split(" ")[1] or b"").decode()
            if user != "fake-client:fake-secret":
                return self._send(401, {"error": "invalid_client"})
            return self._send(200, {"access_token": "fake-token", "expires_in": 3600})
        if self.path == "/v2/checkout/orders":
            oid = f"FAKE{len(ORDERS) + 1:04d}"
            ORDERS[oid] = {"unit": json.loads(raw)["purchase_units"][0], "status": "CREATED"}
            return self._send(201, {"id": oid, "status": "CREATED"})
        if self.path.endswith("/capture"):
            oid = self.path.split("/")[4]
            o = ORDERS.get(oid)
            if not o:
                return self._send(404, {"name": "RESOURCE_NOT_FOUND"})
            if o["status"] == "COMPLETED":
                return self._send(422, {"details": [{"issue": "ORDER_ALREADY_CAPTURED"}]})
            if o["unit"]["invoice_id"] in PAID:
                return self._send(422, {"details": [{"issue": "DUPLICATE_INVOICE_ID"}]})
            o["status"] = "COMPLETED"
            PAID.add(o["unit"]["invoice_id"])
            return self._send(201, self._order(oid))
        return self._send(404, {})

    def do_GET(self):  # noqa: N802
        if self.path.startswith("/v2/payments/captures/"):
            cid = self.path.rsplit("/", 1)[1]
            return self._send(200, {"id": cid, "status": CAPTURE_STATE.get(cid, "COMPLETED")})
        if self.path.startswith("/v2/checkout/orders/"):
            return self._send(200, self._order(self.path.split("/")[4]))
        return self._send(404, {})

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    HTTPServer(("127.0.0.1", int(sys.argv[1] if len(sys.argv) > 1 else 8766)), H).serve_forever()
