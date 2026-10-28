# Turning on WhatsApp through Twilio

Until this is done, the pilot runs fine in manual mode: the dispatcher taps
"Send via WhatsApp" and sends the pre-written message from their own WhatsApp.
Twilio makes it automatic, from the company's own number, with delivery reports.

Do this **after** the app is live on the real domain: Twilio needs to reach
`https://app.miamirescue247.com` for delivery reports and replies.

Twilio's console layout changes from time to time; if a menu name below doesn't match
exactly, search the console for the same words.

## What Ernesto needs to provide (company accounts, not personal)

- A **Twilio account** in the company's name, **upgraded** with a payment card
  (trial accounts can't register a WhatsApp sender). Invite you as a user.
- Access to a **Facebook account that can manage the company's Meta Business portfolio**
  (or one that can create it). Meta owns WhatsApp; the sender is registered to the business.
- The **LLC's legal name, address and website**, for the business profile.

## 1. Buy the number

Twilio Console → Phone Numbers → Buy a number. Pick a **305 or 786 local number** with SMS
and Voice. It costs about $1–2 a month.

The number must **not** already be on WhatsApp or WhatsApp Business. A fresh Twilio number never is.

## 2. Register it as a WhatsApp sender

Twilio Console → Messaging → Senders → WhatsApp senders → Create new sender, choose the number,
then **Continue with Facebook**. In Meta's popup:

1. Pick or create the company's **business portfolio**.
2. Create a **WhatsApp Business Account**.
3. **Display name:** `Miami Rescue 24/7`. Meta reviews it; it must match the business
   (website, signage), so use the real brand name.
4. Verify the number with the code Meta sends to it. Twilio shows the SMS or call in the console.

The sender usually goes online within minutes, sometimes a day or two.

**Meta business verification** (uploading the LLC documents in Meta Business Settings)
is not needed to start. Unverified businesses can message a limited number of people per day,
which is plenty for the pilot. Start it anyway; it takes a few days and lifts the limit.

## 3. Point the sender at the app

In the sender's settings (Messaging → Senders → WhatsApp senders → your number):

- **Webhook URL for incoming messages:** `https://app.miamirescue247.com/api/twilio/inbound`, method POST

That's how replies from customers and technicians ("gate code 4411", "running late") show up on the
dispatch board. Delivery reports need no setup: the app asks for them on every message.

## 4. Create the three templates

Customers fill in a web form and never message us first, so WhatsApp only allows **pre-approved
templates**. The exact text is in [whatsapp-templates.md](whatsapp-templates.md). Create each in
Messaging → Content Template Builder, type **Text**, then submit it for WhatsApp approval with
category **Utility**. Approval takes from minutes to a day. If Meta rejects one or files it under
Marketing, send the rejection reason over and the wording can be adjusted.

Each approved template has a **Content SID** starting with `HX`.

## 5. Put the keys on the server

From the Twilio Console home page: **Account SID** and **Auth Token**. In `.env` on the droplet:

```
TWILIO_ACCOUNT_SID=AC...
TWILIO_AUTH_TOKEN=...
TWILIO_WHATSAPP_FROM=+1305...          # the number from step 1
TWILIO_TEMPLATE_CUSTOMER_EN=HX...
TWILIO_TEMPLATE_CUSTOMER_ES=HX...
TWILIO_TEMPLATE_TECH=HX...
```

Leave `WHATSAPP_MODE=manual` for now, apply the settings, and send yourself a test of each template:

```bash
docker compose up -d api
docker compose exec api python -m app.cli test-whatsapp --to +1YOURNUMBER
docker compose exec api python -m app.cli test-whatsapp --to +1YOURNUMBER --lang es
docker compose exec api python -m app.cli test-whatsapp --to +1YOURNUMBER --tech
```

All three should arrive on your WhatsApp. If one doesn't, Twilio Console → Monitor → Logs → Messaging
shows why.

## 6. Switch on

```
WHATSAPP_MODE=twilio
```
```bash
docker compose up -d api
docker compose logs api | grep -i whatsapp     # no "settings are empty" error
```

Assign a test job to yourself as a technician, with your own phone as the customer.

## How it behaves

- **On assign**, the customer (in their language) and the technician get their messages automatically.
  Reassigning sends fresh ones.
- **Delivery is tracked.** "Delivered" and "read" are written to the job's Activity. If a message
  **isn't delivered**, most often because the customer's number isn't on WhatsApp, the job shows a red
  banner on the dispatch board with the reason, so someone calls them. **I've handled it** clears it.
- **Replies** from customers or technicians are attached to their job and flagged the same way.
  Nobody is answered automatically. To write back, call them, or message them from the dispatch phone.
- **The manual Send via WhatsApp buttons stay** on every job as a backup.
- If Twilio's settings are incomplete, the API logs an error at startup naming what's missing,
  and messages fail visibly on the board instead of silently.

## Costs

Twilio's per-message fee plus Meta's fee for utility templates, roughly a cent or less per message
in the US, plus the number. Check Twilio's WhatsApp pricing page for current rates.

## Later: SMS fallback

The brief asks for SMS as a fallback for customers without WhatsApp. Sending SMS to US numbers
requires **A2P 10DLC registration** (brand and campaign) in Twilio, which can take one to a few
weeks. If SMS should follow soon after the pilot, start that registration now.
