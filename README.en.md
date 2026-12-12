# Presentation Timer

[日本語](README.md) · English

<a href="https://icetype.github.io/presentation-timer/"><strong>Open the timer</strong> · https://icetype.github.io/presentation-timer/</a> · [English help](https://icetype.github.io/presentation-timer/guide.html)

Control the timer from a phone, tablet, or laptop and show the remaining talk and Q&A time on a tablet or other device at the lectern. Open it in a browser without installing an app or creating an account. You can also time a talk on a single device.

<a id="quick-start"></a>

## Start a talk

1. **Choose the time.** At the top of the screen, choose **Short talk** (12 minutes + 3 for Q&A), **Standard talk** (20 + 5), or **Long talk** (30 + 10). You can [adjust all the preset times](#bell-times).
2. **Check the display and sound.** If you’re using a lectern display, [connect it to the timekeeper](#connect) before the talk. Press **Ring bell** on the timekeeper’s device to check the sound.
3. **Press Start when the talk begins.** The clock color, progress bar, and bells show how much time is left. The timer switches to Q&A and then overtime automatically. Use **Pause** to stop briefly and **Resume** to continue.
4. **Move on to the next talk.** Select **Reset** and confirm if prompted. Press **Start** when the next talk begins.

On a single device, select **Display** (the monitor icon) for a larger clock. Select **Exit display** to return to the controls.

[![Visual guide to presets, lectern setup, bell signals and timekeeper handover](docs/presentation-timer-guide-en.png)](docs/presentation-timer-guide-en.png)

<a id="bell-times"></a>

## Set the times and bells

Choose the preset to edit and open **Settings** (the sliders icon). Enter each bell time as **elapsed time from the start of the talk**. Each bell must come later than the previous one. For a 20-minute talk followed by five minutes of Q&A, enter **25:00** for **Q&A ends**. The summary below the fields shows the talk and Q&A durations and the time between the reminder and the end of the talk. Select **Save preset** after editing the name or times.

| Bell time | Enter | What happens |
| --- | --- | --- |
| **Reminder** | 18:00 | One bell. The white countdown turns yellow with two minutes of the talk left. |
| **Talk ends** | 20:00 | Two bells. The orange Q&A countdown starts at five minutes. |
| **Q&A ends** | 25:00 | Three bells. The clock turns red and counts up into overtime. |

Each segment of the progress bar shows its duration when the label fits. **▼** marks the current position. Selecting another preset or saving a new name or time resets the clock to the start.

Use **Settings → Auto bells** to turn scheduled bells on or off. Each press of **Ring bell** sounds one strike, even with automatic bells off. Adjust **Bell volume** for both and use **Test bell** to hear the result. Sound changes take effect and are saved immediately; **Save preset** is not needed. If the bell is silent, check Silent mode on iPhone or media volume on Android.

If **Resume sound** appears on the timekeeper after waking or unlocking the device, or returning from another tab, press it to enable bells again. This also applies when using just one device.

This browser saves presets and sound settings for the next time you open the page. Keep the timer tab visible during the talk.

### Correct the elapsed time

While the timer runs, you’ll be asked to confirm **Reset**, switching presets or saving changes to a preset. The clock keeps running until you confirm. Select **Cancel** to keep timing. When paused, **Reset** takes effect immediately.

The timekeeper can see elapsed time on the left and the next bell on the right above the time bar. “1 bell in 02:00” means a single ring in two minutes. Select it to check the three bell times or change the volume while the timer keeps running.

Short landscape screens hide this row. You can also open **Settings** to change the volume or adjust elapsed time while paused.

If you started the timer 10 seconds late, select **Pause → Adjust** and press **+10 s**. This adds 10 seconds to elapsed time and subtracts 10 seconds from the time remaining in the talk. Adjust by 1 second, 10 seconds or 1 minute in either direction. Connected displays update automatically. Select **Done** and then **Resume**.

Skipped bells stay silent. Moving back before a bell re-arms it. **Auto bells off** leaves manual bells available. **Bells muted** means the volume is zero.

<a id="connect"></a>
<a id="connect-presenter-displays"></a>
<a id="connect-a-phone-to-the-lectern-display"></a>

## Connect the lectern display

**One Timekeeper can control multiple Presenter displays.** The timekeeper’s device controls the timer and sounds the bells. The lectern displays show the time. For most setups, connect each device to the internet.

The default connection method on GitHub Pages relies on **[PeerServer Cloud, an external service provided by PeerJS](https://peerjs.com/server/cloud)**. If the service is down, devices may be unable to connect or reconnect. Timing on one device and syncing through a relay server you specify do not require PeerJS.

With one timekeeper device and one lectern display, follow these steps for a quick setup starting at the lectern.

1. **At the lectern**, open the timer and select **Connect**. Select **Presenter**. The lectern shows a QR code and a six-digit code.
2. **Connect the timekeeper’s device**

   - **QR code**. Scan the lectern’s QR code and open the link.
   - **Invitation link**. Select **Copy link** at the lectern, send the link to the timekeeper, and open it on their device.
   - **Six-digit code**. Open **Connect** in the timer, enter the six digits shown at the lectern under **Join with a code**, and select **Join**.

3. When the connection dialog closes, choose the preset for the talk on the timekeeper’s device. Check that the lectern shows the same remaining time. Both devices show **Connected** with a green dot at the top; select it to see the six-digit code. The timekeeper also sees how many displays are connected.

<details>
<summary>Show the timer at the chair’s table and elsewhere</summary>

If you’re setting up several displays, it’s easier to start with the timekeeper’s device.

- **Before connecting any displays.** Select **Connect → Timekeeper** on the timekeeper’s device.
- **After the first display connects.** The connection dialog closes. Select **Connected** at the top of the timekeeper’s screen to show the QR code for additional displays.

On each display you want to connect, scan the **same QR code** from the timekeeper’s screen and open the link. You can also join with the invitation link or six-digit code.

</details>


### Between talks and at the end of the session

| What you want to do | What to press |
| --- | --- |
| Start the next talk on the same devices | Select **Reset** on the timekeeper’s device. |
| Change timekeepers on the same device | The next timekeeper can use the controls straight away. |
| Switch to the next timekeeper’s device | Keep the timer visible at the lectern. On the outgoing device, select **Connected → Hand over**. On the new device, scan the handover QR code, open the link the outgoing timekeeper sent via **Copy link**, or select **Connect** and enter the six-digit handover code. |
| Disconnect one display | Select **Connected** at the top right of that display (**Reconnect** if disconnected), then **Leave**. |
| Stop sharing on all devices | Select **Connected → End session** on the timekeeper’s device. |

**Use Hand over between talks.** If the timer is running or paused, the outgoing timekeeper selects **Reset & hand over** to reset it. All three presets, the current selection, and bell settings transfer to the new device. If the timekeeper loses connection during a talk, [reconnect to keep the current time](#reconnect).

### If the devices cannot connect on venue Wi-Fi

1. **First, switch the phone to mobile data.** Turn off Wi-Fi on the phone, then try connecting the timer again.
2. **If that fails, switch the remaining devices to mobile data too.** For a tablet or laptop, try connecting it to that phone’s hotspot. If it still won’t connect, try another phone’s hotspot.

<details>
<summary>Use a relay server (optional)</summary>

A relay server can sync the timer when venue Wi-Fi blocks direct connections between devices.

If the organizer gives you a relay URL, enter it under **Connect → Server** on the device sending the invitation before choosing a role.

The QR code and invitation link include the relay URL. If the timer won’t open in your iPhone’s QR code reader, open the same invitation link in Safari.

When using a six-digit code, enter the same relay URL under **Connect → Server** on the device entering the code. This applies to initial connections, handovers, and reconnections.

[For organizers: set up a Cloudflare relay](docs/cloudflare.en.md)

The venue firewall may also block access to the relay, even if you run it yourself. If that happens, **try connecting over mobile data.**

</details>

The connection dialog shows **Direct connection** or **Relay server**. Connect before the talk because creating or joining a session resets the standalone clock.

If a display drops out, the timekeeper sees a count such as **1 of 2 presenters connected**. Handover can finish with one display. A returning display that received the new address can follow the handover automatically. If the count stays low, select the count and scan the new QR code on each missing display.

<a id="reconnect"></a>

### If the connection drops during a talk

If you recover a running timer in a different browser, press **Resume sound** before the next bell.

On both the timekeeper’s device and the lectern display, open the browser and select the timer tab. Unlock either device first if needed. If you closed the tab, open the timer page again in the same browser. The devices usually reconnect automatically.

**The clock may be running normally while bell audio is still suspended.** If **Resume sound** appears on the timekeeper, press it to enable bells again. This does not pause or reset the timer.

If a device stays offline, show the QR code on the other device.

- **Reconnect the timekeeper.** Select **Reconnect** at the lectern.
- **Reconnect the lectern display.** Select **Reconnect** on the timekeeper’s device (**Connected** at the top if another display is connected).

On the device you want to reconnect, scan the QR code on the other device or open the link shared via **Copy link**. If you open it in a different browser as timekeeper, it picks up the lectern’s last known timer state and all three presets.

To use a six-digit code, select **Connect** and enter the code shown on the other device. As timekeeper, use the original browser with its saved connection. If the lectern shows a yellow **Reconnect** button, select **Reconnect → Leave** there before entering the code.

To forget an old connection, open **Reconnect** or **Connection**, then select **Leave** on the display or **Disconnect** on the timekeeper if it is shown. This clears this device’s saved connection and resets its timer without ending the session on other devices, unlike **End session** while connected.

[After reloading a tab](https://icetype.github.io/presentation-timer/guide.html#reload)

<details>
<summary>Session lifetime and data use</summary>

- Sessions last 24 hours from creation. Creating or joining one resets the standalone timer on that device.
- Closing a tab or browser does not end the session. Select **End session** on the timekeeper’s device when sharing is finished.
- A relay checks for updates about every two seconds. With one timekeeper and one display on a stable connection, relay traffic is about 2.8 MB per device per hour based on local HTTP measurements. With a direct connection, timer messages alone total about 1.5 MB per device per hour. Page loads and reconnections affect actual usage.

</details>

## Host your own copy

These steps are optional; they are not needed to use the public app.

### Publish with GitHub Pages

1. Create a GitHub repository and upload the project. **Extract the ZIP and place the contents of the `presentation-timer` folder at the repository root, including the hidden `.github/` directory.** Use `main` as the branch name.
2. Open **Settings → Pages**. Under **Build and deployment → Source**, select **GitHub Actions**.
3. Open **Actions → Deploy Presentation Timer to Pages → Run workflow**, or push a new commit to `main`.
4. After the workflow succeeds, open the deployment URL shown by GitHub.

The workflow runs the tests and publishes the app in `dist/`. If you use another branch name, update both the push trigger and deployment condition in `.github/workflows/pages.yml`.

<a id="local"></a>

### Run locally or offline

**One device:** open the downloaded `dist/index.html` in a browser. The timer and bells work without internet.

**Multiple devices on a local network:** install Node.js 22.13 or later and run this from the project directory:

```sh
npm start
```

No `npm install` is needed. Open the printed **LAN address**, such as `http://192.168.1.20:8787`, on every device, then connect as usual. Leave Server URL empty.

Every device must be able to reach the server over Wi-Fi or a wired network. Internet access is not required. Keep the server running; its sessions are lost when it stops. Screen wake lock may be unavailable on an HTTP LAN address, so check the devices' sleep settings.

<a id="cloudflare"></a>

### Use a Cloudflare relay

For elapsed-time adjustments and display counts across handovers, update both the timer and the relay to this version. This update does not change the D1 schema.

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
