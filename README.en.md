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
2. To change the times, open **Settings**, enter each bell time in the **min** and **sec** fields, then press **Save preset**.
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

Presets and sound preferences are saved **in this browser for this site**. They remain after closing the page or ending a session, but clearing the site's browser data removes them. During handover, the incoming device saves the names and times of all three presets. The app volume and Auto bells setting transfer as well.

A connected Presenter uses the Timekeeper's settings for its display. Its own saved presets remain unchanged; **Leave** returns it to the preset selected before joining.

## Connect presenter displays

**One Timekeeper can connect to several Presenter displays at once.**

1. **Show the QR code at the lectern.** Open the app on the lectern device and select **Connect → Presenter**.
2. **Scan the QR code with the timekeeper’s phone.** Open the link from the phone’s camera. The phone becomes the **Timekeeper**, and the lectern device displays the timer.
3. Check that the time matches on both screens, then press **Ring bell** on the phone to test the sound.

If scanning is inconvenient, use **Copy link** at the lectern to send the invitation, or enter all six digits (including any leading zero) under **Connect → Join session** on the phone and select **Join**. With the public app, connect both devices to the internet and normally leave **Server** blank (**Automatic**).

If the Timekeeper is ready first, select **Connect → Timekeeper** there and scan its QR code on the lectern device.

### During and after a talk

| What you want to do | Where to do it |
| --- | --- |
| Check the connection | Look at the top of the Timekeeper screen. With a relay, a connected status means at least one Presenter is online. |
| Start the next talk on the same devices | Select **Reset** on the Timekeeper. The devices stay connected with the same code. |
| Disconnect one display | Select **Connection → Leave** on that Presenter. |
| Stop sharing | Select the six-digit code on the Timekeeper, then **End session**. Sessions expire 24 hours after creation. |

### If a display disconnects during a talk

**Keep the Timekeeper tab open and bring the timer back to the foreground on the Presenter.** It reconnects automatically. If it stays offline, select **Leave** on that Presenter and scan the Timekeeper’s current QR code again.

- **Presenter offline** means the Timekeeper can no longer see any active Presenter. The relay marks displays offline five seconds after the last recorded contact. The Timekeeper shows this on its next check, normally about five to seven seconds after that contact, plus network delay.
- While **Reconnecting…** is shown, the Presenter keeps displaying the last state it received. On reconnection it shows the Timekeeper’s current time, including any **Pause**, **Resume**, or **Reset** during the interruption.
- If the Timekeeper itself loses the relay, select **Continue on this device** to keep timing locally. Create a new session when you want to share again.

### If the devices cannot connect on the same Wi-Fi

University and conference Wi-Fi networks sometimes block direct connections between devices.

- **To keep both devices on venue Wi-Fi**, enter a relay URL that both can reach under **Connect → Server** before creating the session. The QR code and invitation link include the URL. When joining by six-digit code, enter the same URL on the joining device too. [Set up a Cloudflare relay](#cloudflare)
- **If you do not have a relay**, switch either device to mobile data and reconnect using the Timekeeper’s current QR code.

### Change timekeeper devices during a break

1. Leave the lectern displays open. On the outgoing Timekeeper, select **Hand over**. If the timer is running or paused, confirm the reset.
2. Scan the handover QR on the incoming Timekeeper, open the invitation link, or join using the six-digit handover code. Both devices return to the timer automatically when the transfer finishes.

At least one Presenter must connect to the incoming Timekeeper to complete the handover. If another display was asleep and does not reconnect, scan the new Timekeeper’s QR on that display.

The incoming Timekeeper receives all three presets, the current selection, volume and Auto bells setting. The handover code lasts 10 minutes. While waiting, the outgoing Timekeeper can select **Cancel handover**. If both operators use the same device, simply pass it to the next operator.

<details>
<summary>Data use, update interval, and reloading the timer</summary>

- On a stable connection, relay traffic is about 2.2 MB per device per hour, extrapolated from local HTTP measurements. For P2P, timer messages alone total about 1.0 MB per device per hour. Page loads and reconnections affect actual data use.
- The relay is polled about every two seconds. Timekeeper controls normally appear on the Presenter within about two seconds plus network delay.
- Keep the timer visible on both devices. Sync and bells may stop during sleep. Reloading the same tab reconnects it to the original session. The Presenter returns automatically. A running timer includes the time spent reloading the Timekeeper. Select **Continue** to enable bells. A paused timer stays paused until you select **Resume**.
- Creating or joining a session resets the standalone timer on that device. Anyone with the code or invitation link can view the shared timer.

</details>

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

When venue Wi-Fi blocks direct connections, the Timekeeper and Presenter can share timer updates by connecting to the same Cloudflare Worker over HTTPS. You can keep using the GitHub Pages app. No domain purchase or always-on computer is required.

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
