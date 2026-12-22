# mobile-device-farm

Lets coding agents run end-to-end tests on real phones connected to a Mac, by cable or Wi-Fi:
iPhones and Android phones.
Several agents can ask at once: each phone serves one run at a time, in order.

It does not run tests itself. It finds the phone, checks it, reserves it, starts a test tool,
cleans up, and explains common failures.

**Status:** early. All agents on one Mac. Tried with one React Native app, on an iPhone over Wi-Fi
and cable, and on an Android phone over cable.

## Install

Needs macOS and Node 20.12 or newer, plus Xcode for iPhones, and `adb` and `aapt2` from the Android
SDK for Android phones.

```bash
git clone https://github.com/hszouszcz/mobile-device-farm.git
cd mobile-device-farm
npm install
npm link   # puts "farm" on PATH
npm install -g --ignore-scripts maestro-runner@1.1.31
```

Keep the folder: `farm` runs from it. To update, run `git pull && npm install` there.

Then prepare the phone ([iPhone](docs/prepare-iphone.md), [Android](docs/prepare-android.md)) and
check it with `farm doctor`.

## Use

```bash
farm devices
farm run --app build/MyApp.app --env APP_ID=com.example.dev e2e/login.yaml
farm run --app build/app-release.apk --env APP_ID=com.example.dev e2e/login.yaml
farm exec -- ./my-tests.sh
```

- `run` reinstalls the app, **which erases its data on the phone**, and runs Maestro flows with
  [maestro-runner](https://github.com/devicelab-dev/maestro-runner).
- The app file picks the platform. `exec`, `devices` and `doctor` take `--platform ios|android`.
- `exec` reserves the phone for any other command and gives it the phone in `DEVICE_FARM_UDID`
  (for Android also in `ANDROID_SERIAL`).
- `--json` prints a result for agents: status, exit code, report folder and hints.

`farm --help` lists the options and exit codes.

## Teach your agents

The farm is a command line tool, so any agent that can run shell commands can use it. The package
contains a [skill](skills/mobile-device-farm/SKILL.md) that tells agents when and how:

```bash
farm skill install
```

This links it into `~/.agents/skills`, which Codex, Gemini CLI and GitHub Copilot read, and into
`~/.claude/skills` for Claude Code. Use `--dir` for another skills folder.

For an agent without skills, add this to the instructions it reads, such as `AGENTS.md`:

```markdown
To test on a real phone, run `farm skill` and follow the instructions it prints.
```

## Prepare your project

The app must be a signed device build (`.app`) or an APK. React Native apps need the Release
configuration, because a phone cannot reach Metro on localhost.

Reports go to `.device-farm/reports` in the current folder. Add `.device-farm/` to your
`.gitignore`; reports contain screenshots.

## Configure

Optional, in `~/.device-farm/config.json`, shared by all projects on the Mac:

```json
{
  "devices": { "<udid>": { "name": "small-iphone" } },
  "allowedApps": ["*.dev", "*.staging"],
  "allowedNetworks": []
}
```

- `devices`: friendly names, by UDID (Android: serial number).
- `allowedApps`: bundle IDs and package names that `run` may reinstall. Default: `*.dev`, `*.debug`, `*.staging`,
  `*.test`. This protects a production app from losing its data.
- `allowedNetworks`: written by `farm wifi allow`; iPhones only, see [Wi-Fi](docs/prepare-iphone.md#wi-fi).

## How the queue works

Each phone has a lock file in `~/.device-farm/locks`, held with `lockf -k`, which serves waiting
runs in order. There is no background service. The system frees the phone when a run ends or
crashes, and the next run stops a tool that a killed run left behind.

## Add a test tool

Implement `Tool` from [src/tools/tool.ts](src/tools/tool.ts) and list it in
[src/tools/index.ts](src/tools/index.ts).

## Develop

```bash
npm test
```

The tests use a fake phone and fake tools. They need `ps`, which some command sandboxes block.

## License

[MIT](LICENSE)
