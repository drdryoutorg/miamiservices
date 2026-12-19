# Acceptance tests

Manual checks, written so somebody who did not build the thing can run them and tell whether it
works. Each row is one action and what should happen. "Fails" means the step goes red in GitHub
Actions, not that something is wrong with the test.

Sections are added as areas get covered. A — Android build and signing is the first.

## A. Android build and signing

Run these from the **Actions** tab of `drdryoutorg/miamiservices`.

| # | Do | Expect |
| --- | --- | --- |
| A1 | Open **Actions** → **Android build (unsigned)** → **Run workflow** on `main` | Green. Artifact **android-unsigned-\<n\>** holds four files: an unsigned `.apk` and `.aab` for each of `customer` and `tech` |
| A2 | Open the run's **Show what came out, and prove it is unsigned** step | "customer: built, no signature block" and the same for "tech" |
| A3 | Open a pull request that changes anything under `android/` | **Android build (unsigned)** runs on the PR and passes. **Android release (signed)** does not appear |
| A4 | On that PR's run, open any step's log and search for `ANDROID_KEYSTORE` | No value anywhere. The release secrets are on the `release` environment, which this workflow never names |
| A5 | Open **Actions** → **Android release (signed)** → **Run workflow** on `main`, leave the tick box clear | The run starts, then pauses on **Review deployments** and waits |
| A6 | While it is waiting, look at the job | Nothing after **Check the secrets are actually set** has run. No build, no signing |
| A7 | Approve the deployment | The job continues and finishes green |
| A8 | Open the **Align, sign, and check who signed each one** step | One group per app. Each ends "match: … will open as an app". The customer app is checked against `request.…`, the technician app against `app.…` |
| A9 | Inside each group | Either "already aligned" or "not aligned; aligning" |
| A10 | Open the **Shred the keystore** step | "keystore removed from the runner" |
| A11 | Download artifact **android-signed-\<n\>** | Holds `miami-rescue-customer.apk` and `miami-rescue-tech.apk`, plus an unsigned `.aab` for each. The AABs are unsigned on purpose |
| A12 | Install the APK on an Android phone and open it | Opens full screen as **Miami Rescue**. **No browser address bar across the top** |
| A13 | In the app, tap the phone number | The phone dialler opens with "(305) 748-3629" |

### The safety net actually bites

| # | Do | Expect |
| --- | --- | --- |
| A14 | Run **Android release (signed)** with **test_fingerprint_mismatch** ticked, and approve it | Builds and signs fine, then **fails** at **Who signed it** |
| A15 | Read that step's output | A warning that the expected fingerprint is being replaced, then an error naming the address bar as the symptom |
| A16 | Look at the run's **Artifacts** | None. A build that failed the check is never published |
| A17 | Check **Shred the keystore** on that failed run | Still ran, and still says "keystore removed from the runner" |

### Edge cases

| # | Do | Expect |
| --- | --- | --- |
| A18 | Delete one of the four secrets on the `release` environment, then run a signed build | Fails at **Check the secrets are actually set**, naming the missing one. Nothing is built |
| A19 | Run a signed build while the site is unreachable | Fails at **Who signed it** with "Refusing to ship an APK that cannot be checked against the site it is locked to" |
| A20 | Publish an `assetlinks.json` that omits `com.miamirescue247.app`, then run a signed build | Fails with "does not mention com.miamirescue247.app at all" |
| A21 | Compare the `versionCode` of two signed builds | The later run's is higher. It is the workflow run number, not the `1` in `build.gradle` |
| A22 | Install a newer signed APK over an older one, without uninstalling | Installs as an update. Data and session survive |
| A23 | Try to start **Android release (signed)** from a branch that is not `main` | Refused. The environment only allows `main` |
| A24 | Push a commit straight to `main` | Rejected. `main` takes changes through pull requests only |

### The technician app

| # | Do | Expect |
| --- | --- | --- |
| A25 | Install **miami-rescue-tech.apk** on a phone that already has the customer app | Both installed, side by side. Red icon is the customer app, dark icon is **My jobs** |
| A26 | Open **My jobs** | Splash shows the mark over "My jobs", then the setup-code screen. **No browser address bar** |
| A27 | In dispatch, open a technician → **Phone app** → issue a code. Type it into the app | The technician's own jobs appear |
| A28 | In dispatch, press **New private link** for that technician | The app is logged out. The old code and the old link are both dead |
| A29 | Pair again, then have dispatch assign that technician a job | A notification arrives, shown under **My jobs** rather than under Chrome |
| A30 | Check Android app info for **My jobs** → Permissions | Notifications listed. The customer app does **not** list it |
| A31 | Open the technician app and try to reach the dispatch board | Not reachable from inside the app |
| A32 | Compare the two apps' versions in Android settings | Same version number, different package names |
