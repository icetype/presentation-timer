# Presentation Timer

[日本語](README.md) · English

**<https://icetype.github.io/presentation-timer/>** · [English help](https://icetype.github.io/presentation-timer/guide.html)

A browser timer for conference talks. No installation or account is needed. Switch between **Short talk** (12 minutes + 3 for Q&A), **Standard talk** (20 + 5), and **Long talk** (30 + 10) at the top of the screen. The clock color, progress bar, and bell signals show how the talk is progressing.

## Quick start

1. Open the timer on a phone, tablet, or computer. You can use one device on its own. If you also use a lectern display, [connect the devices](#connect) before starting.
2. Choose a preset and press **Ring bell** to check the sound. To change the times or volume, see [Set the times and bells](#bell-times).
3. Press **Start** when the talk begins. The clock switches to Q&A and then to overtime automatically. Use **Pause** and **Resume** as needed.

On a narrow screen, use the sliders icon for **Settings** and the monitor icon for **Display**. On a single device, select **Display** for a larger clock and **Exit display** to return to the controls.

[![Visual guide to presets, lectern setup, bell signals and timekeeper handover](docs/presentation-timer-guide-en.png)](docs/presentation-timer-guide-en.png)

<a id="bell-times"></a>

## Set the times and bells

Open **Settings**, edit the selected preset’s name or bell times, then select **Save preset**. Enter all three times in minutes and seconds **from the start of the talk**. For example, **Standard talk** starts with these settings.

| Bell time | Enter | What happens |
| --- | --- | --- |
| **Reminder** | 18:00 | One bell. The white countdown turns yellow with two minutes of the talk left. |
| **Talk ends** | 20:00 | Two bells. The orange Q&A countdown starts at five minutes. |
| **Q&A ends** | 25:00 | Three bells. The clock turns red and counts up into overtime. |

The numbers on the progress bar give the length of each planned segment. **▼** marks the current position. Selecting another preset or saving a new name or time resets the clock to the start.

Use **Settings → Auto bells** to turn scheduled bells on or off. Each press of **Ring bell** sounds one strike, even with automatic bells off. Adjust **Bell volume** for both and use **Test bell** to hear the result. If the bell is silent, check Silent mode on iPhone or media volume on Android.

This browser saves presets and sound settings for the next time you open the page.

<a id="connect"></a>
<a id="connect-presenter-displays"></a>

## Connect a phone to the lectern display

The lectern device is the **Presenter** display. The timekeeper’s phone is the **Timekeeper**. It controls the clock and sounds the bells. You can connect several displays. Both devices need internet access when using the public app.

1. **At the lectern**, open the timer and select **Connect**. Select **Presenter**. A QR code appears on the lectern screen.
2. **On the timekeeper’s phone**, scan that QR code with the camera and open the link.
3. Choose a preset on the phone. When the lectern shows the same time, you are ready to start.

**If you cannot scan the code**, select **Copy link** at the lectern and open that link on the phone. To use a code instead, select **Connect** on the phone, enter all six digits (including any leading zero) in the **Join with a code** field, and select **Join**.

**If you set up the timekeeper’s phone first**, select **Connect → Timekeeper** on the phone. On the lectern device, open the invitation link or join with the code shown on the phone. You can also scan the QR code if the lectern device has a camera.

A connected display shows the timekeeper’s settings. Selecting **Leave** returns it to its own preset.

### Between talks and at the end of the session

| What you want to do | What to press |
| --- | --- |
| Start the next talk on the same devices | Select **Reset** on the phone. The devices stay connected with the same code. Press **Start** when the next talk begins. |
| Give the same phone to the next timekeeper | Simply pass it to the next person. |
| Switch to a different timekeeper’s phone | Leave the lectern display open. On the outgoing phone, select the **six-digit code → Hand over**. On the incoming phone, scan the handover QR code and open the link. |
| Disconnect one display | Select **Connection → Leave** on that display. |
| Stop sharing on all devices | Select the **six-digit code → End session** on the timekeeper’s phone. |

If the timer is running or paused during handover, the outgoing timekeeper confirms the reset. Once a display connects to the new phone, **Handover complete** appears briefly and the timer returns automatically. All three presets, the current selection, bell volume, and the **Auto bells** setting transfer to the new phone.

### If the devices cannot connect on the same Wi-Fi

Venue Wi-Fi can block direct connections between devices on the same network. Try switching either device to mobile data and reconnecting with the QR code on the device that sent the invitation.

**To keep both devices on venue Wi-Fi**, use a relay server that both can reach. On the device sending the invitation, enter the relay URL under **Connect → Server** before selecting a role. The QR code and invitation link include the relay URL. To join by six-digit code, enter the same URL on the joining device too. For ordinary use of the public app, leave **Server** blank (**Automatic**). [Set up a Cloudflare relay](docs/cloudflare.en.md)

### If a display disconnects during a talk

**If you close a tab, reopen the timer on the same device in the same browser.** With the saved connection details, the timekeeper returns to the controls and the lectern returns to the display. If both tabs were closed, reopen both. A running timer keeps advancing. Select **Continue** on the timekeeper to enable bells again. A paused timer stays paused until you select **Resume**.

After sleep or a network interruption, bring the timer to the foreground on both devices. The lectern reconnects automatically and shows any **Pause**, **Resume**, or **Reset** made while disconnected.

| Device to reconnect | Where to show the QR code | Where to scan it |
| --- | --- | --- |
| Lectern (Presenter) | Select **Reconnect** on the timekeeper (the **six-digit code** if another presenter is online). | Scan at the lectern and open the link. |
| Timekeeper | Select **Reconnect** on the reconnecting lectern display. | Scan and open the link on the device that will control the timer. |

If the original browser still has its connection details, the lectern’s six-digit code also works there. In a different browser, open the QR link to take over the elapsed time, running or paused state, and all three timekeeper presets from that lectern, including their names, bell times, and the current selection. To use additional displays, reconnect them using the new timekeeper’s QR.

If the lectern has no camera, select **Copy link** on the phone and open the invitation link at the lectern. [Connection and recovery help](https://icetype.github.io/presentation-timer/guide.html#connections)

<details>
<summary>Session lifetime and data use</summary>

- Sessions last 24 hours from creation. Creating or joining one resets the standalone timer on that device.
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

Automatic pairing on GitHub Pages uses PeerJS public connection services. You do not need to run a server, but service availability or network restrictions may prevent a connection.

<a id="local"></a>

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
