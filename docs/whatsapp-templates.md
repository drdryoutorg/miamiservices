# WhatsApp templates (for Twilio)

Step-by-step setup, from buying the number to switching on: [twilio-setup.md](twilio-setup.md).

The pilot starts in **manual mode**. When a job is assigned, the dispatch board shows
"Send via WhatsApp" buttons that open WhatsApp with the message already written, and the
dispatcher presses send. That needs no API keys.

To send automatically through Twilio, WhatsApp requires **pre-approved templates**. Our
customers fill in a web form and never write to us first, so a normal free-text message
would be rejected. Create these three templates in Twilio Console → Messaging → Content
Template Builder, type **Text**, category **Utility**, and submit them for WhatsApp approval.
Approval usually takes from a few minutes to a day.

Meta does not allow a template to start or end with a variable, which is why each message
ends with a short closing sentence. The manual messages use the same wording.

## 1. Customer, English (`mr_assigned_customer_en`, language: English)

```
Miami Rescue 24/7: Hi {{1}}, {{2}} ({{3}}) has been assigned to your request {{4}}. Follow the status here: {{5}} Thank you for choosing us.
```
Sample values: 1 = Maria, 2 = Carlos Méndez, 3 = Electrical, 4 = MR-1042,
5 = https://request.miamirescue247.com/track/abc123

## 2. Customer, Spanish (`mr_assigned_customer_es`, language: Spanish)

```
Miami Rescue 24/7: Hola {{1}}, {{2}} ({{3}}) fue asignado a su solicitud {{4}}. Vea el estado aquí: {{5}} Gracias por confiar en nosotros.
```

## 3. Technician (`mr_new_job_tech`, language: English)

```
New job {{1}}: {{2}} at {{3}}. Open your jobs: {{4}} Drive safe.
```
Sample values: 1 = MR-1042, 2 = Electrical problem or new line, 3 = 123 SW 8th St, Miami, FL 33130,
4 = https://app.miamirescue247.com/t/xyz789

## Switching on

Put each template's Content SID (starts with `HX`) in `.env`:

```
WHATSAPP_MODE=twilio
TWILIO_ACCOUNT_SID=AC...
TWILIO_AUTH_TOKEN=...
TWILIO_WHATSAPP_FROM=+1305...
TWILIO_TEMPLATE_CUSTOMER_EN=HX...
TWILIO_TEMPLATE_CUSTOMER_ES=HX...
TWILIO_TEMPLATE_TECH=HX...
```

Then `docker compose up -d`. Every send, and every failure, is written to the job's
Activity log. If a send fails, the manual WhatsApp buttons are still there as a backup.
