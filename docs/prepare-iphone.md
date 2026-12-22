# Prepare an iPhone

Do these steps once per phone. Afterwards run `farm doctor`: it checks what a Mac can read and
lists the rest for you to check.

## Choose the phone

Use a separate test phone, with no personal data, personal Apple account or payment cards.

It should have **no passcode**. iOS does not let automation enter one, so a locked phone waits for
a person. If "Turn Passcode Off" is greyed out, a management profile or a work account probably
requires the passcode. Do not remove those from a work phone; use another phone.

A phone with a passcode works too, as long as someone unlocks it and it stays unlocked.

## On the Mac

1. Install Xcode and open it once.
2. Sign in under **Xcode > Settings > Accounts** with an account of the team that signs the app.
   The test tool installs its own helper app on the phone, signed for the same team.

## On the phone

1. Connect the cable, unlock the phone and tap **Trust**. Open Xcode's device window and wait until
   the phone is ready.
2. **Settings > Privacy & Security > Developer Mode**: on. The phone restarts.
3. **Settings > Developer > Enable UI Automation**: on. The phone may ask for the passcode during
   the first run.
4. **Settings > Privacy & Security > Tracking > Allow Apps to Request to Track**: off. Otherwise the
   system prompt covers the app and tests fail to find its first screen.
5. **Settings > Display & Brightness > Auto-Lock**: Never.
6. **Settings > General > Software Update > Automatic Updates**: off, so that iOS does not change
   between runs.

Keep the phone on a charger.

## Cable or Wi-Fi

Prefer a cable. The test agent on the phone then accepts no connections from the network.

### Wi-Fi

Without a cable, the agent's port on the phone has to be open to the Wi-Fi network during a run.
The agent can tap, type and take screenshots. It requires a random token for each run, but the
token travels over plain HTTP.

The farm therefore refuses to run over Wi-Fi until the owner of the Mac agrees, with
`"allowLanAgent": true` in `~/.device-farm/config.json`. The consent applies to every network the
Mac and the phone join, so use a trusted one, ideally a separate network for the farm.

Pair the phone by cable first. It must be on the same network as the Mac.

## When something changes

| Event                              | What to do                                                 |
| ---------------------------------- | ---------------------------------------------------------- |
| The phone restarted                | Unlock it once, then run `farm doctor`                     |
| iOS or Xcode was updated           | Open Xcode's device window, then run `farm doctor`         |
| The signing certificate expired    | Sign in to Xcode again and rebuild the app                 |
| Signing fails on a missing profile | Run again; Xcode creates the profiles during the first run |

## Not tried yet

- A run on a phone without a passcode whose screen is off.
- Several phones at once.
