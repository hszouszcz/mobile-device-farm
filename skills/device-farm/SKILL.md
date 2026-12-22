---
name: device-farm
description: Run end-to-end tests on a real iPhone connected to this Mac, sharing it with other agents. Use when a change has to be verified on real hardware, or when the user asks for a test on a real phone.
---

# Device farm

1. Run `farm doctor --json`. Report every `problem` with its `fix` and stop: a person has to solve
   it. Mention `manual` checks only when a run fails.
2. Build the app for a device before you ask for the phone, so that you do not hold the queue.
   Rebuild after every change that you want to test. React Native apps need the Release
   configuration.
3. Run the tests in the background, because the phone may be busy:

   ```bash
   farm run --json --app <App.app> --env <NAME=value> <flow.yaml>
   ```

   For a tool other than Maestro, use `farm exec --json -- <command>`. The command finds the phone
   in `DEVICE_FARM_UDID`.

4. Read `status` in the JSON:
   - `passed`, `failed`: the tool ran. For a failure, read `hints` first, then `reportDir`.
     A system prompt or a signing error is not a bug in the app.
   - `timeout`: the tests took longer than `--run-timeout`.
   - `error`: the tests did not run. Exit code 75 means that the phone was busy the whole time.

Rules:

- `farm run` erases the app's data on the phone. Never add a production app to `allowedApps`.
- Never set `allowLanAgent` or `DEVICE_FARM_ALLOW_LAN_AGENT` yourself. It opens a port on the phone
  to the network, and only the owner of the Mac may allow that.
- These commands reach the phone through Apple's tools, which a command sandbox usually blocks. Ask
  the user for permission to run them outside the sandbox.
- Do not run `maestro-runner`, `xcodebuild test` or similar directly on the phone. That would skip
  the queue and disturb another agent.
