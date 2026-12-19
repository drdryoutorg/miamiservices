# The iPhone app

The same thing the Android app is: a native shell around the website, not a second copy of it.
One `WKWebView` filling the screen, pointed at the customer request page. Every change pushed to
the site is live in the app the next time it opens — there is nothing to rebuild and nothing to
re-submit for ordinary changes.

The shell exists to do the handful of things a web page cannot do for itself on an iPhone:

- **Phone links.** A web view will not dial `tel:` on its own. The page offers "Call us" as the
  way through when anything else fails, so this is the one that actually matters.
- **Outside links** open in a Safari sheet with a Done button, rather than replacing the page and
  leaving no way back.
- **JavaScript dialogs.** `alert`, `confirm` and `prompt` do *nothing at all* in a bare web
  view — the page waits forever for an answer. The technician page uses `confirm()` before
  cutting a phone loose, so these are wired to real iOS alerts.
- **No signal.** WebKit's own failure page says "Safari cannot open the page", which inside an app
  reads as though the app is broken. There is a proper screen instead, in English and Spanish.

## Which site it points at

[`MiamiRescue/Site.swift`](MiamiRescue/Site.swift) — one constant. That file plus the bundle
identifier is the entire difference between the customer app and a technician app.

Everything else follows the site: the background colour is `--paper` from `tailwind.config.js` in
both light and dark, and the web view runs edge to edge because the page already pads itself with
`env(safe-area-inset-*)` and asks for `viewport-fit=cover`.

> **The domain move.** When `request.miamirescue247.com` goes live, `Site.start` has to change and
> the app has to be rebuilt and re-uploaded. An installed build only knows the host it shipped
> with. Same caveat as the Android app, for the same reason.

## Building it

**You do not need a Mac.** The `iOS app` workflow in `.github/workflows/ios.yml` does it on a
GitHub macOS runner. Run it by hand from the Actions tab — it is never on a push, because macOS
runners bill at ten times the Linux rate on a private repository.

It builds for the simulator, installs it, launches it, checks it is still running twenty seconds
later, and saves a screenshot. No Apple account is involved in any of that; a simulator build
needs no signing at all. The screenshot and the built `.app` come back as artifacts.

On a Mac, the same thing by hand:

```sh
brew install xcodegen
cd ios && xcodegen generate && open MiamiRescue.xcodeproj
```

The `.xcodeproj` is generated from [`project.yml`](project.yml) and is not committed, so there is
no enormous `project.pbxproj` to fight over in a diff.

## Getting it onto a real iPhone

Apple allows no equivalent of handing someone an APK. A build reaches a phone through TestFlight
and nowhere else, and TestFlight needs a paid Apple Developer Program account.

Once that account exists, add four repository secrets
(Settings → Secrets and variables → Actions) and the second job in the workflow comes alive:

| Secret | Where it comes from |
| --- | --- |
| `APPSTORE_KEY_ID` | App Store Connect → Users and Access → Integrations → App Store Connect API → the key's ID |
| `APPSTORE_ISSUER_ID` | the same page, at the top |
| `APPSTORE_PRIVATE_KEY` | contents of the `AuthKey_XXXX.p8` file, which can only be downloaded once |
| `APPLE_TEAM_ID` | Apple Developer → Membership details |

Then run the workflow with **"Also send it to TestFlight"** ticked. Signing happens through the
API key, so there is no certificate or `.p12` to export, store or rotate by hand. The build number
is the workflow run number, so every upload is higher than the one before it.

Two things must be done once, in App Store Connect, before the first upload will be accepted:
the app record has to exist, and the bundle identifier `com.miamirescue247.app` has to be
registered to it. That identifier is permanent — it can never be changed after the first upload.

The TestFlight half of the workflow has never run, because there has been no account to run it
against. Expect to shake it out on the first attempt.

## What it deliberately does not do

- **Push notifications.** Web Push does not work inside a `WKWebView` — it needs a real APNs
  registration and native code, which is a genuine feature rather than shell work. The customer
  request page does not offer notifications, so nothing is missing today. Pointing this shell at
  the technician page would change that: `needsHomeScreen()` in `frontend/src/lib/push.js` returns
  true inside a web view, so the page would tell the technician to add it to the Home Screen —
  which, inside an installed app, is nonsense. Handle that before shipping a technician build.
- **Camera and photo access.** The customer page has no file input, so no usage strings are
  declared. Add `NSCameraUsageDescription` and `NSPhotoLibraryUsageDescription` to `Info.plist`
  before any page inside the app grows one, or the picker will fail silently.

## If it is ever submitted to the App Store

App Review Guideline 4.2 rejects apps that are only a repackaged website. The shell's own
behaviour — native dialogs, phone links, the offline screen — is the argument against that, and
it is a real one, but it is not a guarantee. Submission is not the plan right now; TestFlight is.
