# Prepare an Android phone

Do these steps once per phone. Afterwards run `farm doctor`: it checks what a Mac can read and
lists the rest for you to check.

## Choose the phone

Use a separate test phone, with no personal data, personal Google account or payment cards.

It should have **no PIN, password or pattern**. The farm wakes the screen and swipes a plain lock
screen away, but it cannot enter a code.

## On the Mac

Install the Android platform tools (`adb`) and build tools (`aapt2`), for example with Android
Studio. The farm takes them from `PATH`, `ANDROID_HOME` or `~/Library/Android/sdk`.

## On the phone

1. **Settings > About phone**: tap **Build number** seven times to unlock Developer options.
2. **Developer options > USB debugging**: on.
3. Connect the cable and allow this Mac, with **Always allow from this computer**.
4. **Developer options > Stay awake**: on. Keep the phone on a charger.
5. Some makers need more: Xiaomi, for example, has **Install via USB** and
   **USB debugging (Security settings)** in Developer options.

## Cable or Wi-Fi

Both work, and no consent is needed: the test agent on the phone listens only on the phone itself
and is reached through `adb`.

For Wi-Fi use **Developer options > Wireless debugging** (Android 11 or newer), pair once with
`adb pair`, and connect with `adb connect`. That connection is encrypted and limited to paired
computers. Avoid `adb tcpip`, which lets `adb` listen on the network without encryption.

A phone connected both ways counts as one phone, used over the cable.

## Differences from iPhones

- Installing over an app keeps its data on Android, so `farm run` erases it first (`pm clear`).
  Runs start clean on both.
- A phone keeps only one signature per app. If it has the app signed with another key, uninstall it
  once.
- Emulators are left out.

## Not tried yet

- Wi-Fi. A physical phone was tried over cable only (Pixel 4a, Android 13).
- Several Android phones at once. One Android phone and one iPhone at once work.
