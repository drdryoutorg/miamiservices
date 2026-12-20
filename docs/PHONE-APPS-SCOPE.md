# Phone apps: scope for the two native apps

Agreed with Ernesto in December 2026: **two apps, customers and technicians. The dispatch board
stays on the web**, used from a computer.

**Where the line sits.** We deliver submission-ready builds. Store submission, listings,
screenshots, pricing, distribution choices and anything Apple or Google says back are Ernesto's,
on his accounts. Section 5 is a handover note for when he gets there; it is not work in this
scope, and nothing here waits on it.

---

## 1. Where this starts

**The customer app is already shipped on both platforms.**

| | Android | iPhone |
|---|---|---|
| State | released, installed | build 4 uploaded and valid |
| Package / bundle | `com.miamirescue247.app` | `com.miamirescue247.app` |
| Built by | `android-release.yml` | `ios.yml` |
| Points at | `request.…/` | `request.…/` |

**The technician side is already built as a web app**, and every decision Ernesto confirmed is
already how it works:

- Technicians have no accounts and no passwords. Their private link `/t/<access_token>` is their
  credential.
- A dispatcher issues a **one-time setup code** from the technician panel. The technician types
  it once at `/app` and the app keeps what it gets back. Eight characters, shown `ABCD-EFGH`,
  no `0/O` or `1/I/L` because it gets read down a phone line. Single use, expires in 15 minutes.
- Pairing returns the technician's **ordinary access token**, never a credential of its own. So
  "New private link" still cuts off a lost phone in one click, and logs the app out at the same
  time. That is structural, not a promise: there is no second credential that could be missed.
- `/app` already has its own web manifest, so it installs to a Home Screen with its own name and
  icon.

**So nothing in section 1 needs building.** What remains is wrapping `/app` as a native app on
each platform, and replacing one piece of plumbing that does not survive the wrapping.

### One thing that is not where you would guess

The technician surface is served from the **`app.` domain**, not `request.`. Technician links are
built from `STAFF_BASE_URL`, and that is also where the dispatch board lives. Both domains serve
`/app` and `.well-known/assetlinks.json` today, so either could host the app, but the technician
app should follow the links technicians are actually sent.

Consequence: an app scoped to that whole origin can reach the dispatch board URL. Not a security
hole — the board needs a login the technician does not have — but untidy, so the app's scope gets
narrowed to prevent it.

---

## 2. What "submission-ready" means

The definition of done for each app, on each platform. Everything in this list is ours.

| | Android | iPhone |
|---|---|---|
| Package / bundle id | `com.miamirescue247.tech` | `com.miamirescue247.tech` |
| Signed | release key, fingerprint checked against the live `assetlinks.json` on every build | App Store distribution signing through CI |
| Icons | all launcher densities, adaptive, plus splash | 1024px marketing icon and every required size |
| Name | own launcher name, distinct from the customer app | own display name |
| Permission strings | notifications, written in plain English and Spanish | notifications, camera and location strings only where actually used |
| Push | working end to end, on a real device | working end to end, on a real device |
| `assetlinks.json` | new package added, served on both domains | n/a |
| Version stamping | from the CI run number | from the CI run number |
| Reviewer access | n/a | demo technician, section 4 |
| Test build for Ernesto | signed APK on a direct link | TestFlight build |

Delivered means: Ernesto installs the test build, it opens, he gets a push notification on his
own phone, and the binary he submits is the one we handed him.

---

## 3. Phase 1 — Android technician app

The cheap half, and it keeps notifications working for free.

1. **A second Android project**, `com.miamirescue247.tech`, pointing at `app.…/app`. Separate
   package, own icon and launcher name, so a technician can have both apps installed without
   confusion.
2. **Notification delegation turned on.** `DelegationService.java` is already generated and
   sitting inert in the project; `enableNotifications` is a flag currently set to `false`.
   Flipping it lets the app receive the Web Push the site already sends, shown under the app's
   own name. **No APNs equivalent, no Firebase, no new server code.**
3. **A second entry in `assetlinks.json`** for the new package. One file, built once, served on
   both domains, so one entry covers both. Same signing key as the customer app — one key signs
   any number of apps, and it keeps the backup story to a single file.
4. **CI extended** to build and sign both apps. The signing, approval gate, fingerprint check and
   release machinery already exist and are proven; this is parameterising them, not rebuilding
   them.
5. **Scope narrowed** so the app cannot wander onto the dispatch board.

Nothing on the server. Nothing in the pairing flow. No new notification transport.

**Out:** a signed APK on a direct link, installing alongside the customer app.

---

## 4. Phase 2 — iPhone technician app, and APNs

The substantial half, and the reason is one sentence:

**Web Push does not work inside a `WKWebView`.** iOS delivers Web Push only to a page added to
the Home Screen from Safari. Wrap `/app` in a native shell and job alerts stop arriving — the
single feature a technician most needs. There is no flag for this and no workaround. The only
route is native push, which means APNs.

1. **A second iOS target**, `com.miamirescue247.tech`, pointing at `app.…/app`. The existing
   shell is written so that the site it opens and its bundle identifier are the only things that
   differ between apps.
2. **A native APNs client**: permission prompt, registration with Apple, handing the device token
   to the server, and handling a notification that arrives in the foreground, in the background,
   and from cold start — the last of which is the one that gets skipped and then comes back as
   "tapping the alert doesn't open the right job".
3. **An APNs sender on the server**, alongside the existing Web Push one. Signed JWT to Apple's
   HTTP/2 endpoint, token refresh, retry, and handling the "this device is gone" response so dead
   tokens get cleaned up the way dead Web Push subscriptions already are.
4. **Device storage** so one technician can have a phone on Web Push and a phone on APNs at once
   without either masking the other.
5. **Delivery parity**: the events that raise a Web Push today raise an APNs notification for an
   APNs device, same wording, same deep link into the job.

### Flag before this starts

Push on iOS cannot be verified in a simulator. **Phase 2 needs a physical iPhone**, and nobody on
the build side has one. Either Ernesto tests each iteration — which makes every round trip a day
— or a cheap used device gets bought for the project. Worth settling before Phase 2 opens, not
during it.

---

## 5. Reviewer access

A reviewer opens the technician app and sees one screen: **"Enter your setup code."** They have
no code, and an app a reviewer cannot get into is rejected.

Our codes make it worse than usual: single use, 15-minute expiry. Any code written into review
notes is dead long before anyone reads it, and if two reviewers look, the first spends it.

**A demo technician**, with a code that behaves differently from every real one:

- A setting holds a demo code. Unset, nothing anywhere changes.
- Set, and typing it returns **one specific demo technician**, without spending the code and
  without checking expiry.
- That technician is seeded with a few invented jobs — invented names, addresses and phone
  numbers — so the app looks like a working day's work rather than an empty list.
- It is hidden from auto-dispatch and from the dispatcher's assign list, so a real job can never
  be routed to it by accident.
- Ernesto can change or clear the code himself, which is the revocation he asked for, applied to
  this one extra door.

**Built.** How to turn it on, off, and what the code can reach:
[docs/APP-REVIEW.md](APP-REVIEW.md).

It is a separate branch in one function. The real path keeps its single-use and expiry behaviour
untouched — that behaviour is what makes a short, spoken code safe, and it is not worth weakening
for this.

Plainly: the code is a standing credential, and what it grants is a view of invented jobs
belonging to a technician who can never be assigned a real one. If it leaked, someone sees fake
data.

---

## 6. Handover note for Ernesto

Not our work. Listed so he is not surprised by it, and so nothing in Phases 1 and 2 is waiting on
any of it.

**Before we can finish Phase 2, he provides:**

| | What |
|---|---|
| 1 | An **APNs Auth Key** (`.p8`). Different from the App Store Connect key he already sent; same portal, different section. One key covers the whole team and both apps |
| 2 | The bundle ID `com.miamirescue247.tech` registered, with **Push Notifications** enabled |
| 3 | A second App Store Connect app record for the technician app |

**When he submits, he will need:** screenshots, a description, a privacy policy URL, App Privacy
answers, an age rating, a support URL, and the demo code from section 4 in the review notes. Each
app needs its own set.

**Two things worth knowing in advance**, because they shape decisions he will be asked to make:

- **TestFlight builds expire 90 days after upload.** Fine for testing. If TestFlight is ever used
  as the long-term way technicians get the app, someone has to re-upload every 90 days, forever.
- A technician app has no public audience, so a listing anyone can find invites accidental
  downloads and the reviews that follow. Apple's **unlisted distribution** exists for exactly
  this, and the request has to come from the Account Holder — him — after the app record exists.
  His call, and he should make it knowing the option is there.

---

## 7. Out of scope

Stated so it is not assumed:

- **Store submission, listings, screenshots, review correspondence, pricing, distribution
  choices.** His accounts, his call, his work.
- **Customer accounts.** Agreed: booking stays open, tracking stays the private WhatsApp link.
- **A native dispatch app.** Agreed: the board stays on the web.
- **Customer push notifications**, on either platform. None today, none planned. On iPhone it
  would be the whole of Phase 2 again, for a second app.
- **A rewrite away from web views.** Both apps stay shells around the live site, which is what
  lets a change to the site reach every installed app with no rebuild and no resubmission.
- **Google Play.** Android apps are handed out as direct APKs. The route to Play, if ever wanted,
  is in `RELEASING.md`, and it must start by uploading the existing signing key or the app's
  identity splits in two.
