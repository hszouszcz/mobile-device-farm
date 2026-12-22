# device-farm

Lets coding agents run end-to-end tests on real phones connected to a Mac, by cable or Wi-Fi.
Several agents can ask at once: each phone serves one run at a time, in order.

It does not run tests itself. It finds the phone, checks it, reserves it, starts a test tool,
cleans up, and explains common failures.

**Status:** early. iPhones only, all agents on one Mac. Android is planned.

## Install

Needs macOS, Xcode and Node 20.12 or newer.

```bash
npm install
npm link
npm install -g --ignore-scripts maestro-runner@1.1.31
```

Then [prepare the iPhone](docs/prepare-iphone.md) and check it with `farm doctor`.

## Use

```bash
farm devices
farm run --app build/MyApp.app --env APP_ID=com.example.dev e2e/login.yaml
farm exec -- ./my-tests.sh
```

- `run` reinstalls the app, **which erases its data on the phone**, and runs Maestro flows with
  [maestro-runner](https://github.com/devicelab-dev/maestro-runner).
- `exec` reserves the phone for any other command and gives it the phone in `DEVICE_FARM_UDID`.
- `--json` prints a result for agents: status, exit code, report folder and hints.

`farm --help` lists the options and exit codes. Agents can use
[skills/device-farm](skills/device-farm/SKILL.md).

The app must be a signed device build. React Native apps need the Release configuration,
because a phone cannot reach Metro on localhost.

Reports go to `.device-farm/reports` in the current folder. Add `.device-farm/` to your
`.gitignore`; reports contain screenshots.

## Configure

Optional, in `~/.device-farm/config.json`, shared by all projects on the Mac:

```json
{
  "devices": { "<udid>": { "name": "small-iphone" } },
  "allowedApps": ["*.dev", "*.staging"],
  "allowLanAgent": false
}
```

- `allowedApps`: bundle IDs that `run` may reinstall. Default: `*.dev`, `*.debug`, `*.staging`,
  `*.test`. This protects a production app from losing its data.
- `allowLanAgent`: see [Wi-Fi](docs/prepare-iphone.md#wi-fi).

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
