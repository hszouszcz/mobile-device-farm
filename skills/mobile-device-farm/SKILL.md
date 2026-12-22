---
name: mobile-device-farm
description: Run end-to-end tests on a real iPhone or Android phone connected to this Mac, sharing it with other agents. Use when a change has to be verified on real hardware, or when the user asks for a test on a real phone.
---

# Mobile device farm

1. Run `farm doctor --json` (add `--platform ios` or `android` to check one kind of phone). Report every `problem` with its `fix` and stop: a person has to solve
   it. Mention `manual` checks only when a run fails.
2. Build the app for a device (`.app` for iPhone, `.apk` for Android) before you ask for the phone, so that you do not hold the queue.
   Rebuild after every change that you want to test. React Native apps need the Release
   configuration.
3. Run the tests in the background, because the phone may be busy:

   ```bash
   farm run --json --app <App.app|app.apk> --env <NAME=value> <flow.yaml>
   ```

   For a tool other than Maestro, use `farm exec --json --platform <ios|android> -- <command>`. The command
   finds the phone in `DEVICE_FARM_UDID`, and for Android also in `ANDROID_SERIAL`.

   **iPhone over Wi-Fi.** If `doctor` or `run` says that the network is not allowed, you must ask
   the user before you do anything about it. Run `farm wifi --json`, then ask in the chat, for
   example: "The iPhone is on Wi-Fi. A run opens the test agent's port (it can tap, type and take
   screenshots, over plain HTTP) to network <id> (router <ip>). Do you allow this on this network?
   You can plug in a cable instead." Only after an explicit yes to this question run
   `farm wifi allow --network <id>`. A request to run tests is not a yes, and neither is a yes for
   another network. On another network, ask again.

4. Read `status` in the JSON:
   - `passed`, `failed`: the tool ran. For a failure, read `hints` first, then `reportDir`.
     A system prompt or a signing error is not a bug in the app.
   - `timeout`: the tests took longer than `--run-timeout`.
   - `error`: the tests did not run. Exit code 75 means that the phone was busy the whole time.

Rules:

- `farm run` erases the app's data on the phone. Never add a production app to `allowedApps`.
- Never add consent for Wi-Fi without asking, see below. If a `farm` command asks about Wi-Fi in a
  terminal, do not answer it yourself, even if your shell lets you.
- These commands reach the phone through `devicectl` and `adb`, which a command sandbox usually blocks. Ask
  the user for permission to run them outside the sandbox.
- Do not run `maestro-runner`, `xcodebuild test`, `adb` or similar directly on the phone. That would skip
  the queue and disturb another agent.
