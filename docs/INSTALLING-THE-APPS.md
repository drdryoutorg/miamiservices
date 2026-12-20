# Getting the apps onto phones

*Written for Ernesto, not for developers. No commands, nothing to install on a computer.
For how the apps are built and signed, see [RELEASING.md](RELEASING.md) and
[../ios/README.md](../ios/README.md).*

There are **two apps**, and each exists on both Android and iPhone:

| App | Who it's for | What it opens |
|---|---|---|
| **Miami Rescue** | customers | the request form |
| **My jobs** | technicians | that technician's jobs |

Both are the live website in an app shell. That matters more than it sounds: when something on
the site changes, every installed app gets it the next time it opens. **A new download is only
needed when the app's name, icon or web address changes** — not for ordinary fixes.

---

## Android — about five minutes

Android is the easy one. There is no store involved and nothing to set up first.

### Putting it on a phone

1. Open the download link **on the phone itself**, not on a computer.
2. Chrome will say the file is from an unknown source and ask whether to allow it to install
   apps. **Allow it.** This is normal for any app not coming from the Play Store, and Android
   only asks once.
3. Tap **Install**, then **Open**.

The current links are on the
[releases page](https://github.com/drdryoutorg/miamiservices/releases) — always take the newest
one. Two files:

- `miami-rescue-customer.apk` → installs as **Miami Rescue**
- `miami-rescue-tech.apk` → installs as **My jobs**

They are separate apps and can both be on the same phone.

### Giving it to a technician

Send them the link for `miami-rescue-tech.apk` by WhatsApp. They tap it, allow the install, and
that's it. Then sign them in — see **Signing a technician in**, below.

### If the app opens with a web address bar across the top

Stop and tell Irsa. That means the phone did not accept the app's signature. It still runs, so
it looks like it's merely ugly — it isn't. It means something is wrong with how the app was
built, and the same build should not be handed to technicians.

---

## iPhone — more steps, and some are only yours

Apple does not allow an app to be installed from a link the way Android does. Until the apps are
approved and on the App Store, iPhones get them through **TestFlight**, which is Apple's own app
for trying apps before they're public.

### Part 1 — what you do once, in App Store Connect

This part is yours alone. Nobody else can do it, including Irsa.

For **each** of the two apps:

1. Go to **App Store Connect → your app → TestFlight**.
2. The build appears under **iOS Builds** after Apple finishes processing it — usually within
   the hour of upload. If it says *Processing*, wait.
3. Create a group and add the build to it. **Nothing can be installed until a group exists and
   has a build in it.** This is the single most common place to get stuck.

You will *not* be asked the usual question about encryption and export compliance. The apps use
nothing beyond ordinary HTTPS, and that answer is already built into them — so if you were
expecting that step, its absence is correct, not a sign something was skipped.

Current builds: **customer app build 4**, **technician app build 6**.

### Part 2 — which kind of group

There are two kinds, and the right choice depends on who you're giving it to.

| | **Internal** | **External** |
|---|---|---|
| Who | only people you add as users in App Store Connect | anyone, by email or a shareable link |
| Limit | 100 | 10,000 |
| Apple review first? | no | yes, usually quick |
| Good for | **you, testing it yourself** | **your technicians** |

Use **Internal** for yourself right now — you're already a user, so the build is available
immediately with no waiting.

Use **External** when you want technicians on it. Making each technician a user in App Store
Connect just to test an app would be a mess, and an external group gives you one link you can
send by WhatsApp.

### Part 3 — what each person does on their phone

1. Install **TestFlight** from the App Store (free, made by Apple).
2. Open the invitation — either the email, or the link you sent.
3. TestFlight shows the app with an **Install** button. Tap it.

The app then lives on the home screen like any other.

### Two things about TestFlight that surprise people

- **Builds expire after 90 days.** The app stops opening and says so. That's normal and not a
  fault; it just means a newer build is needed. Once the apps are on the App Store properly,
  this stops being a concern.
- **TestFlight is temporary by design.** It is for testing before release, not a way to run the
  business long-term.

---

## Signing a technician in

Installing the app and signing in are **two separate steps**, and only the first involves a link.

The app opens to one screen: **Enter your setup code.** There is no password and no account.

1. In your dispatcher panel, go to **Technicians** and tap the technician.
2. Tap **New setup code**. You get eight characters, like `RVTK-8M2P`.
3. Read it to them, or send it. They type it into the app once.
4. Capitals, spaces and the dash don't matter.

The code **expires in 15 minutes and works only once**. That's deliberate — it's read aloud and
glanced at, so it has to be worthless by the time anyone else sees it. If it expires before they
get to it, just issue another; issuing a new one kills the old one.

**The first time they open the app it asks permission to send notifications. They must say yes**,
or they won't get job alerts.

### Taking a technician's access away

**New private link** on that technician, in your panel. One click. Their phone stops working
immediately, and any setup code still floating around stops working too. This is the same button
whether they're on the web, Android or iPhone.

---

## After the apps are approved

Everything above is the temporary arrangement. Once Apple and Google have approved them:

- **iPhone** — technicians install from the App Store, or from a private link if you choose
  unlisted distribution. No TestFlight, no expiry.
- **Android** — from the Play Store, instead of the download link.

Signing in does not change. It stays the setup code.

---

## If something isn't working

| What you see | What it means |
|---|---|
| Android app has a web address bar at the top | Signature problem — tell Irsa, don't hand it out |
| iPhone shows nothing to install in TestFlight | No group, or no build added to the group |
| Build says *Processing* for hours | Apple's side; it usually clears, tell Irsa if it doesn't |
| "This beta has expired" | Normal after 90 days — a newer build is needed |
| Setup code refused | It expired or was already used; issue a new one |
| Technician gets no job alerts | Check they allowed notifications when first asked |
| App shows the wrong language | Should be fixed; tell Irsa if you still see it |
