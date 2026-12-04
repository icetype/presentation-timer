# Presentation Timer

[日本語](README.md) · **English**

## Use the app now

**[https://icetype.github.io/presentation-timer/](https://icetype.github.io/presentation-timer/)**

No installation or account is required. This public version is the recommended way to use the timer.

A conference presentation timer for phones, tablets and computers, with a large clock, a time bar showing the schedule and current position, and one-, two-, and three-bell cues. Use one device, or connect **one Timekeeper** to **one or more read-only Presenter displays** using a QR or six-digit code.

For detailed instructions and troubleshooting, open **Help** in the app, available in English and Japanese.

[![Visual guide to presets, presenter displays, bell signals and timekeeper handover](docs/presentation-timer-guide-en.png)](docs/presentation-timer-guide-en.png)

## Quick start

1. Choose one of the three presets in the top toolbar.
2. To change the times, open **Settings**, enter each bell time in the **min** and **sec** fields, then press **Save**.
3. On a phone or tablet, turn off silent mode. Press **Ring bell** on the Timekeeper to check the sound. Press **Start** when the talk begins.
4. Choose **Display** to enlarge the timer for the presenter. Use the **Full screen** icon to fill the screen where supported.

**All three bell times are elapsed times from the start.** Standard (20-minute talk, 5-minute Q&A) uses the settings below. Short (12-minute talk, 3-minute Q&A) also rings the reminder two minutes before the talk ends.

| Setting | Input | Meaning |
| --- | --- | --- |
| Reminder | 18:00 | Reminder eighteen minutes after starting |
| Talk ends | 20:00 | Presentation ends twenty minutes after starting |
| Q&A ends | 25:00 | Q&A ends twenty-five minutes after starting |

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

During sync, bells play on the **Timekeeper only**. Silent mode may mute the bell in Safari on iPhone. On Android, the bell can still play with the ringer muted if media volume is turned up. After connecting or taking over, check the sound with **Ring bell**.

### Saved settings

Each of the three presets stores a name and bell times. Set the times in increasing order: **Reminder → Talk ends → Q&A ends**.

Presets and sound preferences are saved **in this browser for this site**. They remain after closing the page or ending a session, but clearing the site's browser data removes them. During handover, the incoming device saves the names and times of all three presets. Volume and Auto bells settings stay local to each device.

A connected Presenter uses the Timekeeper's settings for its display. Its own saved presets remain unchanged; **Leave** returns it to the preset selected before joining.

## Connect presenter displays

Open [Presentation Timer](https://icetype.github.io/presentation-timer/) on both devices. On **whichever device is ready first**, select **Connect**, then choose this device’s role under **Create session** The device scanning the QR automatically takes the other role.

| First device available | Select | On the other device |
|---|---|---|
| Clock desk | **Timekeeper** | Scan the QR at the lectern to join as Presenter. |
| Lectern | **Presenter** | Scan the QR at the clock desk to join as Timekeeper. |

Alternatively, enter all six digits under **Connect → Join session** and press **Join**, including any leading zero. For either a connection or a handover, use **Copy link** to share the invitation link. If you use a custom relay, the QR code and invitation link include its URL. When joining by six-digit code, set Server to the same URL on the joining device.

**One Timekeeper can connect to multiple Presenter displays at once.** On each additional display, scan the same QR code or enter the six-digit code shown on the Timekeeper. If a Presenter created the session, its invitation accepts one Timekeeper. Use that Timekeeper’s code for all additional displays.

Once the Timekeeper can control a new or handed-over session, it shows **Sound check** on the bell button while the timer is ready. On mobile, turn off silent mode. Press **Ring bell** to test the sound.

### Change timekeeper devices during a break

1. Select the six-digit code at the top of the timer, then **Hand over**. If the timer is running or paused, choose **Reset & hand over** to reset all displays and show the handover QR and six-digit code. **Cancel** keeps the timer running or paused. If the timer is already ready, the code appears immediately.
2. On the incoming device, scan the handover QR. To join by code, open **Connect**, enter the handover code under **Join session**, then select **Join**. Select **Take over** on this device. When handover completes, all three presets replace the ones on this device, and the same preset stays selected. Volume and the Auto bells setting come from the new device.
3. Keep the Presenter displays open. They switch to the new Timekeeper automatically. When the incoming device says **You are the timekeeper**, select **Show timer**. On a phone or tablet, turn off silent mode. Check the sound with **Ring bell**. The outgoing operator can close their tab once it says **Handover complete**.

These steps work whichever device created the initial invitation. While waiting, the outgoing operator can select **Cancel handover** to withdraw the offer. If the timer was reset, it stays ready for the next talk. An unused handover code expires after 10 minutes. If both operators use the same device, simply pass it to the next operator.

For normal use, leave **Connect → Server** empty, showing **Automatic**. Both devices need internet access when using the public app.

The Timekeeper’s connection button shows Presenter availability. With a relay, **Presenter offline** appears after about 15 seconds without a Presenter heartbeat, plus the time until the next check.

Connect before the talk and check the time and controls on both screens. Additional Presenters can also join a running session. A successful **Create session** or **Join** resets that device’s standalone timer. Reloading the same tab restores a standalone timer.

### During and after a session

**Keep the Timekeeper tab open and the app visible on both devices.** Sleeping devices or background tabs may stop synchronizing or playing bells. Where supported, active sessions and Display view keep the screen awake before Start and while paused; adjust the device's sleep settings if needed.

Use **Reset** for the next talk on the same devices; the connection code stays the same. To finish sharing, press **End session** on the Timekeeper. **Leave** on a Presenter disconnects only that display.

Sessions expire **24 hours after creation**. Reset does not extend this time. If the connection cannot be restored after closing or reloading a tab, create a new session and reconnect.

While **Reconnecting…** appears, the Presenter cannot receive new pause or reset commands. It continues from its last received state, so a moving clock does not by itself confirm that the connection is working. If the Timekeeper loses the relay, choose **Continue on this device** in the connection dialog to keep timing from the current position. The same tab can continue from its last confirmed timing after reloading while the relay is offline. Create a new session to resume sharing. Reloading a running or paused timer opens a dialog. If the timer is running, press **Continue** to enable bell audio. The clock keeps counting during the reload. If the timer was paused, press **Resume** to restart it and enable bell audio. Reset returns to the start of the preset.

With a local or Cloudflare relay, a control change normally takes up to about two seconds plus network delay to appear on the Presenter. **Both clocks use the same time reference, so a delayed update does not leave the Presenter clock that far behind.**

Anyone with the code or display link can view the timer. The app prevents duplicate active codes and unintended reconnection when an ended code is reused. However, entering another valid code on the first connection opens that timer. Check both screens before starting.

### Mobile data use

With one Timekeeper and one Presenter on a stable connection, **relay sync used about 2.2 MB per device per hour (0.0022 GB/hour)**, extrapolated from local HTTP traffic. For a direct P2P connection, the timer messages sent and received about every two seconds total about 1.0 MB per device per hour before network overhead. Actual mobile data use varies with the connection, initial page load and reconnections.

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
npm run version:assets
npm run check
npm test
npm run validate:artifact
```

For Cloudflare, run `npm run build`, followed by `npm run validate:artifact -- --worker`. For database changes, run `npm ci`, edit `db/schema.ts`, then run `npm run db:generate` and save the generated SQL and metadata. Do not edit applied migrations.

## License

[MIT](LICENSE). Copyright © 2026 icetype.

The bell recording is based on tonmayster's [“desk bell center.mp3”](https://freesound.org/people/tonmayster/sounds/685111/) under [CC0](https://creativecommons.org/publicdomain/zero/1.0/). See [third-party notices](THIRD_PARTY_NOTICES.md) for the licenses of included components.
