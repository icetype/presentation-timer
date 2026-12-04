# Presentation Timer

[日本語](README.md) · **English**

## Use the app now

**[https://icetype.github.io/presentation-timer/](https://icetype.github.io/presentation-timer/)**

No installation or account is required. This public version is the recommended way to use the timer.

A conference presentation timer for laptops and tablets, with a large clock, a time bar showing the schedule and current position, and one-, two-, and three-bell cues. Use one device, or connect a **Timekeeper** device to a read-only **Presenter** display with a **six-digit numeric code**.

For detailed instructions and troubleshooting, open **Help** in the app, available in English and Japanese.

## Quick start

1. Choose one of the three presets in the top toolbar.
2. To change the times, open **Settings**, enter each bell time in the **min** and **sec** fields, then press **Save**.
3. Press **Ring bell** to check the sound, then **Start**.
4. Choose **Display** to enlarge the timer for the presenter. Use the **Full screen** icon to fill the screen where supported.

**All three bell times are elapsed times from the start.** For a ten-minute presentation followed by five minutes of Q&A:

| Setting | Input | Meaning |
| --- | --- | --- |
| Reminder | 08:00 | Reminder eight minutes after starting |
| Talk ends | 10:00 | Presentation ends ten minutes after starting |
| Q&A ends | 15:00 | Q&A ends fifteen minutes after starting |

The timer counts down the remaining presentation time, then switches automatically to Q&A.

| Phase | Display | Automatic bell cue |
| --- | --- | --- |
| Presentation, before the reminder | **PRESENTATION**: white countdown | — |
| Presentation, after the reminder | **PRESENTATION**: yellow countdown | 1 strike at the reminder |
| Q&A | **Q&A**: orange countdown | 2 strikes when the talk ends |
| Overtime | **OVERTIME**: red count-up of extra time | 3 strikes when Q&A ends |

The time bar uses the same colors. Segment widths are proportional to time; the numbers inside show each planned duration, and **▼** marks the current position.

**Pause** stops the clock temporarily; **Resume** continues it. Use **Reset** to return to the beginning for the next talk. **Choosing a different preset or saving a changed name or bell time automatically resets and stops the timer.**

### Bells and volume

Each press of **Ring bell** produces **one strike**. Press it repeatedly for multiple strikes. In Settings, **Auto bells** turns scheduled bells on or off, and the volume slider adjusts both automatic and manual bells.

With two devices, **bells play only on the Timekeeper**. Check the sound through the actual speakers before the event.

### Saved settings

Each of the three presets stores a name and bell times. Set the times in increasing order: **Reminder → Talk ends → Q&A ends**.

Presets and sound preferences are saved **in this browser for this site**. They remain after closing the page or ending a session, but clearing the site's browser data removes them. They are not automatically copied to another device or browser.

A connected Presenter uses the Timekeeper's settings for its display. Its own saved presets remain unchanged; **Leave** returns it to the preset selected before joining.

## Connect two displays

1. Open the [public app](https://icetype.github.io/presentation-timer/) on both devices.
2. On the Timekeeper, select **Connect → Create session**.
3. On the Presenter, open **Connect**, enter the six-digit code, and press **Join**. Include any leading zero. Alternatively, scan the QR code or open the display link obtained with **Copy link** on the Timekeeper.
4. Once the connection is confirmed, the connection dialogs close automatically. Check the large Presenter display, then use the Timekeeper to start, pause, reset, and make other changes.

For normal use, leave **Connect → Server** empty, showing **Automatic**. Both devices need internet access when using the public app.

The Timekeeper’s connection button shows Presenter availability. With a relay, **Presenter offline** appears after about 15 seconds without a Presenter heartbeat, plus the time until the next check.

Connect before the talk and check the time and controls on both screens. Additional Presenters can also join a running session. A successful **Create session** or **Join** resets that device’s standalone timer. Reloading the same tab restores a standalone timer.

### During and after a session

**Keep the Timekeeper tab open and the app visible on both devices.** Sleeping devices or background tabs may stop synchronizing or playing bells. Where supported, active sessions and Display view keep the screen awake before Start and while paused; adjust the device's sleep settings if needed.

Use **Reset** for the next talk on the same devices; the connection code stays the same. To finish sharing, press **End session** on the Timekeeper. **Leave** on a Presenter disconnects only that display.

Sessions expire **24 hours after creation**. Reset does not extend this time. If the connection cannot be restored after closing or reloading a tab, create a new session and reconnect.

While **Reconnecting…** appears, the Presenter cannot receive new pause or reset commands. It continues from its last received state, so a moving clock does not by itself confirm that the connection is working. If the Timekeeper loses the relay, choose **Continue on this device** in the connection dialog to keep timing from the current position. Create a new session to resume sharing. After reloading, press **Enable bell sound** on the Timekeeper if prompted.

With a local or Cloudflare relay, a control change normally takes up to about two seconds plus network delay to appear on the Presenter. **Both clocks use the same time reference, so a delayed update does not leave the Presenter clock that far behind.**

Anyone with the code or display link can view the timer. The app prevents duplicate active codes and unintended reconnection when an ended code is reused. However, entering another valid code on the first connection opens that timer. Check both screens before starting.

### Unable to connect on the same Wi-Fi?

University or venue Wi-Fi may restrict communication between devices. **If the public app cannot connect, try moving just one device to a phone hotspot using mobile data, or to mobile data directly.** Either device can use the mobile connection.

1. Keep one device on the venue Wi-Fi and connect the other through mobile data or another independent internet connection.
2. If the Presenter does not reconnect, press **Leave** in its connection dialog.
3. Open **Connect**, enter the current six-digit code shown on the Timekeeper, and press **Join**.

Keep the Timekeeper tab open. Some networks may still prevent a connection. If using a local relay, both devices must use networks that can reach that server.

## Host your own copy

These steps are optional; they are not needed to use the public app.

### Publish with GitHub Pages

1. Create a GitHub repository and upload the project. **Extract the ZIP and place the contents of the `presentation-timer` folder at the repository root, including the hidden `.github/` directory.** Use `main` as the branch name.
2. Open **Settings → Pages**. Under **Build and deployment → Source**, select **GitHub Actions**.
3. Open **Actions → Deploy Presentation Timer to Pages → Run workflow**, or push a new commit to `main`.
4. After the workflow succeeds, open the deployment URL shown by GitHub.

The workflow runs the tests and publishes the app in `dist/`. If you use another branch name, update both the push trigger and deployment condition in `.github/workflows/pages.yml`.

Automatic pairing on GitHub Pages uses PeerJS public connection services. You do not need to run a server, but service availability or network restrictions may prevent a connection.

### Run locally or offline

**One device:** open the downloaded `dist/index.html` in a browser. The timer and bells work without internet.

**Two devices on a local network:** install Node.js 22.13 or later and run this from the project directory:

```sh
npm start
```

No `npm install` is needed. Open the printed **LAN address**, such as `http://192.168.1.20:8787`, on both devices, then connect as usual. Leave Server URL empty.

Both devices must be able to reach the server over Wi-Fi or a wired network. Internet access is not required. Keep the server running; its sessions are lost when it stops. Screen wake lock may be unavailable on an HTTP LAN address, so check the devices' sleep settings.

<a id="cloudflare"></a>

### Use a Cloudflare relay

You can host your own synchronization relay on Cloudflare while continuing to use the GitHub Pages app. No domain purchase or always-on computer is required.

**[Cloudflare setup guide (English)](docs/cloudflare.en.md)** · [日本語](docs/cloudflare.ja.md)

The guide covers account preparation, deployment, connecting, updates, free-plan usage, and responsibilities when running a relay.

## Development

The files at the top level of `dist/` are the frontend source. `server/` contains the local server and relay, and `worker/` contains the Cloudflare code. Check changes with:

```sh
npm run check
npm test
npm run validate:artifact
```

For Cloudflare, run `npm run build`, followed by `npm run validate:artifact -- --worker`. For database changes, run `npm ci`, edit `db/schema.ts`, then run `npm run db:generate` and save the generated SQL and metadata. Do not edit applied migrations.

## License

[MIT](LICENSE). Copyright © 2026 icetype.

The bell recording is based on tonmayster's [“desk bell center.mp3”](https://freesound.org/people/tonmayster/sounds/685111/) under [CC0](https://creativecommons.org/publicdomain/zero/1.0/). See [third-party notices](THIRD_PARTY_NOTICES.md) for the licenses of included components.
