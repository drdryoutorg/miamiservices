"""Stand-in for the US Census geocoder, for test runs where census.gov isn't reachable.
Answers in the Census JSON format. A street is "found" if it starts with a house number and
doesn't contain "nowhere" or "fake"; "1450 Brickell Bay Dr" is reported in 33131 (its real ZIP);
streets containing "outage" get an HTTP 503, like the service being down.

  python scripts/fake-census.py 8765
  CENSUS_URL=http://127.0.0.1:8765/geocoder/locations/address uvicorn app.main:app
"""
import json
import re
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlparse


class Census(BaseHTTPRequestHandler):
    def do_GET(self):
        q = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
        street, zip_code = q.get("street", ""), q.get("zip", "")
        low = street.lower()
        if "outage" in low:
            self.send_response(503); self.end_headers(); return
        matches = []
        if re.match(r"^\d+\S*\s+\S", street) and "nowhere" not in low and "fake" not in low:
            real_zip = "33131" if "brickell bay" in low else zip_code
            matches = [{"matchedAddress": f"{street.upper()}, MIAMI, FL, {real_zip}",
                        "coordinates": {"x": -80.19, "y": 25.77},
                        "addressComponents": {"zip": real_zip, "city": "MIAMI", "state": "FL"}}]
        body = json.dumps({"result": {"input": {}, "addressMatches": matches}}).encode()
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


HTTPServer(("127.0.0.1", int(sys.argv[1]) if len(sys.argv) > 1 else 8765), Census).serve_forever()
