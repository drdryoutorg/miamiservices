# Acceptance tests

Manual checks, written so somebody who did not build the thing can run them and tell whether it
works. Each row is one action and what should happen. "Fails" means the step goes red in GitHub
Actions, not that something is wrong with the test.

Sections are added as areas get covered. A — Android build and signing is the first.

## A. Android build and signing

Run these from the **Actions** tab of `drdryoutorg/miamiservices`.

| # | Do | Expect |
| --- | --- | --- |
| A1 | Open **Actions** → **Android build (unsigned)** → **Run workflow** on `main` | Green in roughly 3–5 minutes. Artifact **android-unsigned-\<n\>** holds `app-release-unsigned.apk` and `app-release-unsigned.aab`, both at the top level |
| A2 | Open the run's **Show what came out, and prove it is unsigned** step | "no signature block, as expected" |
| A3 | Open a pull request that changes anything under `android/` | **Android build (unsigned)** runs on the PR and passes. **Android release (signed)** does not appear |
| A4 | On that PR's run, open any step's log and search for `ANDROID_KEYSTORE` | No value anywhere. The release secrets are on the `release` environment, which this workflow never names |
| A5 | Open **Actions** → **Android release (signed)** → **Run workflow** on `main`, leave the tick box clear | The run starts, then pauses on **Review deployments** and waits |
| A6 | While it is waiting, look at the job | Nothing after **Check the secrets are actually set** has run. No build, no signing |
| A7 | Approve the deployment | The job continues and finishes green |
| A8 | Open the **Who signed it** step | "this APK was signed by: efa3a921…d8edd9", then "match: this build will open as an app" |
| A9 | Open the **Align it** step | Either "already aligned" or "not aligned; aligning", then "alignment verified" |
| A10 | Open the **Shred the keystore** step | "keystore removed from the runner" |
| A11 | Download artifact **android-signed-\<n\>** | Holds `app-release-signed.apk` and `app-release-unsigned.aab`, both at the top level. The AAB is unsigned on purpose |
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
