# Releasing the Android app

The app is a Trusted Web Activity: a thin Android shell around
`https://request.miamiservices.duckdns.org/`. It holds no app logic, so shipping a change to the
site does **not** need a new build. A build is only needed when the domain, the app name, the
icon, or the Android project itself changes.

There are two workflows, and the split is the point.

| | Runs when | Touches the key |
|---|---|---|
| `android-build.yml` | every push to `main`, every pull request, or by hand | no |
| `android-release.yml` | by hand only, after approval | yes |

`android-build.yml` produces an unsigned APK and AAB on every pull request, including from
forks. It is allowed to be that open precisely because there is nothing in it worth stealing —
it even fails on purpose if the APK it built turns out to carry a signature block.

## Making a signed build

1. **Actions** → **Android release (signed)** → **Run workflow**, on `main`.
2. The run stops at **Review deployments** and waits. Approve it.
3. When it finishes, the signed APK is on the run page under **Artifacts**, named
   `android-signed-<run number>`.

Send Ernesto the `.apk`. Not over WhatsApp, which blocks the file type — email or a Drive link.
On the phone he taps it and allows "install unknown apps" for whatever delivered it.

The `.aab` in the same artifact is **unsigned and not usable yet**. It is there for the Play
plan below; `apksigner` cannot sign an AAB at all.

### What the approval gate is actually protecting

The four secrets holding the signing key live on the `release` environment, not on the
repository. A workflow that does not name that environment cannot read them, even running on
this repository on `main`. That is why `android-build.yml` is safe to run on fork pull requests:
it is not that it has been told not to look, it is that there is nothing for it to look at.

## The fingerprint check

Near the end of a signed build, the **Who signed it** step reads the certificate out of the APK
it just signed and compares it with the `sha256_cert_fingerprints` published at
`.well-known/assetlinks.json` on the live site. If they differ, the job fails and no artifact is
produced.

This exists because the failure it catches is silent. An APK signed with a key the site does not
vouch for still installs and still runs. It just opens with a browser address bar across the
top, instead of as an app — and nothing anywhere says "signature". Someone looks at it, decides
the app is broken, and never connects it to signing.

The current, correct fingerprint is:

```
EF:A3:A9:21:F9:7A:9F:2F:41:27:EA:1E:CC:00:92:AF:6B:60:00:C6:94:3A:E6:79:ED:72:67:4E:63:D8:ED:D9
```

To prove the check still bites, run the workflow with **test_fingerprint_mismatch** ticked. It
replaces the expected value with a wrong one, so the job must fail at **Who signed it**. That
input can only ever cause a failure — it cannot let a bad build through — which is why it is
safe to leave in place. Never ship an artifact from a run with it ticked.

### When the domain moves

Moving to `miamirescue247.com` means all of this, in order:

1. Serve `.well-known/assetlinks.json` on the new host with the **same** fingerprint above.
2. Change `hostName` in `android/app/build.gradle` and `android/twa-manifest.json`.
3. Change `ASSETLINKS_URL` in `.github/workflows/android-release.yml` — it is in one place at
   the top of the file for exactly this reason.
4. Make a new signed build and give Ernesto the new APK. The old one keeps pointing at the old
   domain, because the URL is compiled into it.

## Where the key lives

`android.keystore` is the app's permanent identity. Android will only accept an update signed
by the same key, and because we hand out APKs directly there is no Play Store and no Google-held
key to fall back on. Lost means no update is ever possible again; leaked means someone else can
sign something Android accepts as genuine. Neither is recoverable.

Copies, as of 2026-12-19:

- `D:\miami-rescue\android\android.keystore` — the working copy. Gitignored; never committed.
- `D:\app-signing-keys\miami-rescue-android\` — a second copy with its password and a README.
- GitHub, as the `ANDROID_KEYSTORE_B64` secret on the `release` environment. **Write-only** —
  GitHub will not read a secret back, so this does not count as a backup.
- One encrypted copy off drive D:, held by the repository owner.

The password, the alias (`android`) and the fingerprint belong in a password manager alongside
the file. The fingerprint is public — it is served to the whole internet in `assetlinks.json` —
so it is the one part safe to write down anywhere, including on the backup itself.

To check that any copy is the real key:

```bash
keytool -list -v -keystore <path> -alias android
```

Enter the password at the prompt. The `SHA256:` line must match the fingerprint above.

## The Play Store plan (not done, do not start by accident)

If the app ever goes on Google Play, the order matters, and getting it wrong permanently splits
the app's identity in two.

1. **Enrol in Play App Signing by uploading the existing key.** Do not let Play generate a new
   one. Uploading the current key is what keeps the app's identity — and therefore the
   fingerprint already published in `assetlinks.json` — valid. Let Play make its own key
   instead, and the published fingerprint stops matching, and the installed TWA grows a browser
   address bar.
2. **Generate a new upload key.** This is a different, replaceable key. It only proves uploads
   come from us; Play strips it and re-signs with the app signing key from step 1. If it leaks,
   Google can reset it — which is the whole reason it exists.
3. **Swap the `release` environment secrets to the upload key.** Same four names, new values.
   Nothing in the workflow changes.
4. **Sign the AAB with `jarsigner`**, not `apksigner`, which does not handle AABs.
5. **Keep the original app signing key offline only.** After step 1 it is no longer needed for
   day-to-day releases, and anything that does not need to be online should not be.

Until all of that happens, the AAB this workflow produces is unsigned and cannot be uploaded
anywhere.
