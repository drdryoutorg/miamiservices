# Getting an App Store reviewer into the technician app

The technician app opens to one screen: **"Enter your setup code."** A reviewer has no code, and
an app a reviewer cannot get into is rejected.

Our codes make that harder than usual, deliberately. They are single use and expire in fifteen
minutes, because they are read down a phone line and glanced at on a dispatcher's screen. A code
written into App Review notes is dead long before anyone reads it, and if two reviewers look, the
first one spends it.

So there is one technician whose code stands.

## Turning it on

On the droplet, in `/opt/miami-rescue`:

```bash
docker compose exec -T api python -m app.cli demo-technician --code RVTK-8M2P
```

Pick your own code. It is eight characters from `23456789ABCDEFGHJKMNPQRSTUVWXYZ` — no `0`/`O`
and no `1`/`I`/`L`, so it cannot be misread. The command prints it back in `ABCD-EFGH` shape;
that is what goes in the review notes.

It also seeds three invented jobs, so the reviewer sees a working day rather than an empty list.
Re-run the same command any time to reset those jobs — a reviewer who taps one through to
**Done** empties the list, and the next review needs it full again. Re-running replaces the jobs
rather than adding a second set.

To see the current state, run it with no arguments.

## Turning it off

Either of these, and they do different amounts:

```bash
docker compose exec -T api python -m app.cli demo-technician --off
```

clears the code, deactivates the technician and deletes the invented jobs.

Or, from the dispatcher panel, **New private link** on that technician — the same one click that
cuts off any lost phone. It rotates the token and clears the standing code, so a reviewer's phone
stops working immediately. This needed no special handling; it is the ordinary revocation path.

**Turn it off once the app is approved.** Nothing breaks if you forget, but it is a standing
credential, and standing credentials should not outlive their reason.

## What the code can actually do

This is the part worth understanding before putting a permanent code in a document.

The demo technician **cannot be sent real work**. Four separate things would have to fail:

1. `dispatch.pick` excludes demo technicians, so auto-dispatch cannot choose one.
2. The dispatcher's assign list excludes them, so nobody can pick one by hand.
3. It covers no county, which auto-dispatch also requires.
4. It is marked off duty.

Its jobs are invented — fictional names, ITU-reserved `555-01xx` phone numbers, and real streets
with house numbers that do not exist on them, so nobody's actual door is in review notes. Those
jobs carry a `demo` flag that keeps them off the dispatch board, out of job search, and out of
the leakage signals, so invented customers never become something Ernesto is asked to act on.

Plainly: **if the code leaked, a stranger would see three made-up jobs belonging to a technician
who can never be assigned a real one.** That is the whole blast radius, and it is why a standing
code is acceptable here when it would not be anywhere else.

## Things that will trip you up

- **"New setup code" refuses this technician.** That button issues a fifteen-minute code and
  replaces whatever was there, which would silently lock App Review out with nothing on screen to
  explain it. Use the CLI to change the code.
- **The technicians page labels the row "App Review demo".** Off duty and no county are two of
  the locks above; without the label the row reads as a colleague somebody forgot to set up.
- **The code must not already belong to a real technician.** The command refuses rather than
  letting the unique index fail at commit.

## What a reviewer still needs from Ernesto

Only the code. Apple asks for sign-in details in **App Review Information → Sign-In Required**;
put the code in the notes field and leave username and password empty, with a line saying the app
is paired with a code rather than an account.
