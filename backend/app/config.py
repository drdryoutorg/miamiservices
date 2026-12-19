from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql+psycopg://mr:mr@localhost:5432/mr"
    secret_key: str = "change-me-in-production"
    session_hours: int = 168  # dispatcher stays logged in for 7 days

    # Customer-facing links (tracking) and staff links (technician view)
    public_base_url: str = "http://localhost:5173"
    staff_base_url: str = "http://localhost:5173"
    cookie_secure: bool = False
    # The /api/docs page lists every endpoint. Handy while developing; off in production.
    api_docs: bool = True

    # Connection pool and the query safety net (see backend/app/db.py).
    # Keep pool_size + db_max_overflow well under the server's max_connections.
    db_pool_size: int = 5
    db_max_overflow: int = 5
    db_statement_timeout_ms: int = 15000
    db_lock_timeout_ms: int = 5000
    db_idle_transaction_timeout_ms: int = 30000

    # Florida contractor licenses renew every two years, so an expiry further out than this
    # can't be real (catches typos and a date pushed forward to dodge the expiry check).
    license_max_days_ahead: int = 800

    upload_dir: str = "./uploads"
    timezone: str = "America/New_York"

    # Florida DBPR licensee data. The state publishes its licensee lists as free public-records
    # downloads; we mirror them nightly and check every license against the state's own record.
    # Turned off, or with the mirror stale, licenses are accepted on format alone as before.
    dbpr_check: bool = True
    dbpr_extract_base: str = "https://www2.myfloridalicense.com/sto/file_download/extracts"
    dbpr_max_age_days: int = 14  # older than this and the mirror stops being trusted

    # Free US Census address lookup (no key). Turn off only if it causes problems.
    address_lookup: bool = True
    census_url: str = "https://geocoding.geo.census.gov/geocoder/locations/address"
    # Customers can only send addresses the lookup finds. (If the lookup service itself is down,
    # requests still go through, flagged "not checked", so an outage never blocks an emergency.)
    address_strict: bool = True
    # Phone numbers must be US (+1) unless this is turned on.
    allow_international_phones: bool = False
    # 555-01xx numbers are fictional (reserved for films and examples), so they're refused like
    # every other 555 number. Test suites turn this on so they can use them without ever
    # messaging a real person. NEVER turn it on in production.
    allow_test_phones: bool = False

    company_name: str = "Miami Rescue 24/7"
    company_phone: str = ""  # shown on the tracking page, e.g. +13055550100

    # WhatsApp: "manual" = dispatcher taps a pre-filled wa.me link (no API needed)
    #           "twilio" = sent automatically through Twilio WhatsApp
    # Web Push: phone notifications from the site, even when it's closed. Generate the keys once
    # with `python -m app.cli generate-push-keys` and put them in .env. Empty = push turned off.
    vapid_public_key: str = ""
    vapid_private_key: str = ""
    vapid_subject: str = "mailto:tech@miamirescue247.com"

    # Apple Push, for the technician iPhone app only. Web Push covers every other phone; Apple
    # does not deliver it to a WKWebView, so the app needs its own transport. Unset means the
    # whole thing is inert, which is what every environment except production wants.
    apns_key: str = ""           # the .p8's contents; \n in .env is unescaped before use
    apns_key_id: str = ""        # the ten characters in the key's filename
    apns_team_id: str = ""
    apns_topic: str = "com.miamirescue247.tech"   # the app's bundle id, which is what Apple calls a topic
    # Sandbox and production are separate services with separate tokens, and sending to the
    # wrong one fails silently. True only when testing against a build signed for development.
    apns_use_sandbox: bool = False
    # Tests only: extra push hosts to accept (comma separated). Never set in production.
    push_test_hosts: str = ""

    # Google Maps. The browser key draws maps (restrict it to our websites and the Maps JavaScript
    # API). The server key asks the Routes API for traffic-aware arrival times (restrict it to the
    # droplet's IP and the Routes API). Without the server key, arrival times are estimated from
    # distance; without the browser key, the tracking page shows the arrival time without a map.
    google_maps_browser_key: str = ""
    google_routes_server_key: str = ""

    # PayPal. PAYPAL_MODE picks which pair of keys is used: sandbox (test money) or live (real money).
    # The client ID is public (it's in the page); the secret stays here, never in the browser.
    # PAYPAL_WEBHOOK_ID comes from the webhook you add in the PayPal app (Developer dashboard).
    paypal_mode: str = "sandbox"
    paypal_test_client_id: str = ""
    paypal_test_secret: str = ""
    paypal_live_client_id: str = ""
    paypal_live_secret: str = ""
    paypal_webhook_id: str = ""
    # Tests only: send PayPal API calls to a stand-in (scripts/fake-paypal.py). Never set in production.
    paypal_api_base: str = ""

    whatsapp_mode: str = "manual"
    twilio_account_sid: str = ""
    twilio_auth_token: str = ""
    twilio_whatsapp_from: str = ""  # e.g. +13055550100
    # Approved WhatsApp templates (Content SIDs, HX...). Required for messages
    # to customers who haven't written to us in the last 24 hours.
    twilio_template_customer_en: str = ""
    twilio_template_customer_es: str = ""
    twilio_template_tech: str = ""


settings = Settings()
