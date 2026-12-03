# Presentation Timer

[日本語](README.md) · **English**

## Use the app now

**[https://icetype.github.io/presentation-timer/](https://icetype.github.io/presentation-timer/)**

No installation or account is required. This public version is the recommended way to use the timer. To synchronize two devices, open this URL on both.

A conference presentation timer for laptops and tablets. It shows a large clock, a clear phase label, a proportional time bar with the current position, and one-, two-, and three-bell cues. Use one device, or connect a **Timekeeper** device to a read-only **Presenter** display with a **six-digit numeric code**.

Open **Help** in the app for the operating guide in English or Japanese. Help opens inside the app without pausing or resetting the timer. It is also available from Settings and Connect; the latter opens the connection instructions directly. The guide files are included as `dist/guide.html` and `dist/guide.ja.html`.

## Quick start

1. Choose one of the three presets in the top toolbar.
2. To change it, open **Settings**. Enter each bell milestone in the separate **min** and **sec** fields, then press **Save**.
3. Press **Ring bell** to check the sound, then **Start**.
4. Choose **Display** to enlarge the timer for the presenter. Tap the **Full screen** icon to fill the screen where supported; the icon remains available in display mode.

**All three bell times are elapsed times from the start.** For example:

| Setting | Input | Meaning |
| --- | --- | --- |
| Reminder | 08:00 | Give the presenter a reminder eight minutes after starting |
| Talk ends | 10:00 | Finish the presentation after ten minutes |
| Q&A ends | 15:00 | Finish the session after fifteen minutes: ten minutes of presentation plus five minutes of Q&A |

The timer begins by counting down from the presentation duration. When the presentation ends, it automatically starts counting down the Q&A duration.

| Phase | Clock | Automatic bell at the milestone |
| --- | --- | --- |
| Presentation, before the reminder | White countdown to the end of the talk | — |
| Presentation, after the reminder | Yellow countdown to the end of the talk | 1 strike at the reminder |
| Q&A | Orange countdown to the end of Q&A | 2 strikes when Q&A begins |
| Overtime | Red count-up without a + sign: `00:00`, `00:01`, `00:02`… | 3 strikes when Q&A ends |

The phase label is hidden before **Start** and after **Reset**. Once started, it shows **PRESENTATION**, then changes to **Q&A** and **OVERTIME**. While paused, **PAUSED** appears below the current phase label and the clock stays the same size. The interface uses Arial/Helvetica sans-serif type with tabular, lining digits; it does not download custom fonts.

**Pause** freezes the timer; **Resume** continues from the same point. **Reset** stops timing, returns to the beginning, and rearms automatic bells without a confirmation dialog. Choosing a different preset or pressing **Save** with a changed name or bell time automatically resets the timer to its stopped, ready state. This works during a presentation, pause, Q&A, or overtime; press **Start** to begin again. Invalid input or unchanged settings do not reset the timer.

### The time bar

Both the Timekeeper and Presenter screens show a bar whose **segment widths are proportional to time**. White runs up to the reminder, yellow from the reminder to the end of the talk, orange covers Q&A, and red shows overtime. A large **▼** marks the current position.

Vertical lines mark the start, the end of the talk, and the end of Q&A. **The scheduled presentation and Q&A occupy 95% of the bar; the remaining 5% is overtime.** Overtime uses the same time scale and fades from red to black in its second half. Once the marker reaches the right edge, it stays there while the overtime clock continues counting up.

During overtime, only the **OVERTIME** label gently pulses on an approximately 1.6-second cycle. The digits, bar, and marker do not blink. The label stays steady while paused or when the device's reduced-motion preference is enabled.

### Bells

Each press of **Ring bell** produces **one strike**. Tap repeatedly for multiple strikes. Manual bells work while stopped, running, or paused, and do not change the timer or its automatic cues.

The app includes a recording of a real desk bell. Automatic double and triple bells use 0.22-second spacing. Once audio is ready, manual playback is requested as soon as the button is pressed, without an added application delay. On touch devices, browser restrictions may require the first tap to be released before audio can be enabled. Actual output latency depends on the browser, operating system, and audio equipment. The recording is adapted from tonmayster's [“desk bell center.mp3”](https://freesound.org/people/tonmayster/sounds/685111/) under [CC0](https://creativecommons.org/publicdomain/zero/1.0/); see [third-party notices](THIRD_PARTY_NOTICES.md) for details.

In Settings, **Auto bells** controls scheduled bells. The volume slider applies to both automatic and manual bells and defaults to 100%. The previous 65% default is upgraded to 100% once; mute and other saved volume settings are retained. **Changing volume, Auto bells, or display mode does not reset the timer.** A joined presenter display stays silent; only the timekeeper rings bells.

### Presets and saved settings

| Preset | Reminder | Talk ends | Q&A ends | Presentation + Q&A |
| --- | --- | --- | --- | --- |
| Short talk | 08:00 | 10:00 | 15:00 | 10 + 5 minutes |
| Standard talk | 13:00 | 15:00 | 20:00 | 15 + 5 minutes |
| Long talk | 25:00 | 30:00 | 40:00 | 30 + 10 minutes |

All three preset names and times can be changed. Milestones must increase in order and fall between `00:01` and `999:59`.

Presets and sound preferences are saved on that device, in that browser's storage for this site. They normally survive closing the page, and **End session does not erase them**. They do not transfer automatically to another device, browser, or domain; clearing the browser's site data removes them. A connected presenter display receives the **active preset and timer state**, so its times do not need to be entered separately. The complete set of three presets is not permanently copied to the presenter display.

### Keyboard shortcuts

| Key | Timekeeper or standalone timer |
| --- | --- |
| Space | Start, pause, or resume |
| R | Reset directly |
| B | Ring one manual bell |
| F | Toggle full screen |
| S | Toggle display view |
| 1 / 2 / 3 | Choose a preset; choosing a different one automatically resets the timer |

Shortcuts are disabled while typing or while a dialog is open. A joined display cannot control the timer or ring bells. Its full-screen control remains available; its connection control lets you leave the display.

## Connect a presenter display

For the initial setup, connect the devices before starting the talk. **An additional presenter display can join a running session without resetting the timekeeper.** If the connecting device has a standalone timer in progress, a valid **Create session** or **Join** action automatically resets that device's timer. Invalid input, such as an incorrectly formatted code, does not reset it.

1. Open the same app on both devices.
2. On the timekeeper, choose **Connect → Create session**.
3. On the presenter device, choose **Connect**, enter the six digits under **Presenter**, and press **Join**. A code displayed as `042 718` is entered as `042718`, preserving the leading zero. You can also open the copied display link.
4. The presenter device switches to a large, read-only display. Start, pause, reset, and select presets on the timekeeper.

Keep the timekeeper tab open and both devices awake. **Bells play only on the timekeeper**, including manual bells. A display link provides viewing, not control.

Leave **Connect → Server** empty for normal use; the Server URL field shows **Automatic**. The app selects the connection method:

| How the app is served | Connection method | Requirements |
| --- | --- | --- |
| GitHub Pages or another static host | PeerJS 1.5.5 and public PeerServer Cloud | Internet and network rules that permit the connection |
| Local server started with `npm start` | Local relay | Devices can reach the server over the LAN; internet is unnecessary |
| A separately deployed app with its built-in relay | Included relay | Both devices can reach that website |

**GitHub Pages peer mode is implemented, but successful end-to-end operation has not yet been verified in the available browser test environment.** The relay path has been tested. See [Verification and limits](#verification-and-limits) before choosing a setup for a meeting.

### Unable to connect on the same Wi-Fi?

University or venue Wi-Fi may restrict communication between devices. **When using GitHub Pages, try moving just one device to mobile data or a phone hotspot that uses mobile data.** Either the timekeeper or presenter can use the mobile connection.

1. Keep one device on the venue Wi-Fi and connect the other through a **phone hotspot using mobile data** or another independent internet connection. On a cellular-enabled tablet, you can turn off Wi-Fi and use mobile data directly.
2. If the presenter shows **Connection unavailable**, select **Leave** in its connection dialog.
3. On the presenter, open **Connect**, enter the current six-digit code shown on the timekeeper, and select **Join**.

Keep the timekeeper tab open. An existing connection showing **Reconnecting…** may recover automatically. If it does not, select **Leave → Connect → Join** on the presenter.

Network restrictions may still prevent a connection. Check synchronization with the actual devices and connections before the event. **This workaround is for automatic pairing on GitHub Pages.** When using a local relay, both devices must remain on networks that can reach that server.

### Code collisions and reconnection

If creation selects a code already in use, the app tries another code. After eight unsuccessful attempts, creation fails; it never joins the existing session.

After the first connection, the display remembers an **immutable 128-bit session identifier** in addition to the six-digit code. If reconnection or reloading finds a different session, the app shows **SESSION CHANGED** and stops synchronization without displaying that other session's timing. Reset and preset changes keep the same identifier.

**A display link from Copy link includes this identifier.** If a code is reused after a session ends, an old link will not synchronize with or display the timing of its replacement. However, entering a different valid six-digit code on a first join displays that other timer. Use the copied link when practical and check both screens before starting. The presenter display remains read-only. The identifier prevents accidental reassignment; it is not a secret password or authentication of the person hosting the timer.

**Updating from an older version that did not save session identifiers:** between talks, reload the app on both devices, create a new session, and reconnect. Old connection details cannot be restored. Do not update during a presentation.

### Connection behavior

Displays calculate elapsed time locally between updates. Control changes still take time to travel, so synchronization is not frame-perfect. If disconnected, a display can continue its last confirmed timing state but cannot reflect a new pause or reset until it reconnects. In PeerJS mode, a disconnected presenter display cannot receive an End session notice and may continue its last timing state until expiry.

Sessions expire **24 hours after creation** in both connection modes. Pausing, resetting, or reloading does not extend that deadline. **For the next presenter on the same two devices, Reset is enough; End session is unnecessary.** Reset keeps the connection code and returns the timer to its ready state. If you leave the tab open without ending the session, the connection remains active; a running timer continues counting overtime after Q&A. When sharing is finished, **End session** ends it directly, without a confirmation dialog. **Leave** on a presenter display disconnects only that display.

Reloading or closing the page does not show a confirmation dialog. Reloading a connected session attempts restoration from that tab's session storage; closing a tab can discard its control information or interrupt peer connections. If restoration fails, create a new session and join with its new code.

## Optional: run locally or offline

### One device

Open `dist/index.html` in a modern browser. The downloaded standalone timer and included bell recording work without internet.

A basic static server is another option:

```sh
python3 -m http.server 8000 --directory dist
```

Open <http://localhost:8000>. This command serves the frontend only; it does not start a local sync relay.

### Two devices on a local network

Install **Node.js 22.13 or later**. From the project directory, run:

```sh
npm start
```

No `npm install` is needed for this runtime. Open the printed **LAN address**, such as `http://192.168.1.20:8787`, on both devices, then create and join a session. Use the LAN address on the timekeeper too, so a copied display link points to an address the other device can reach. Leave Server URL empty.

The devices must be able to communicate over the Wi-Fi or wired network. Guest networks that isolate devices can prevent this. Keep the server running: its in-memory sessions disappear when it stops. Screen wake lock may be unavailable on an HTTP LAN address.

## Optional: publish your own copy with GitHub Pages

1. Create a GitHub repository and upload the project, including `.github/`. If using the ZIP, extract it and place the **contents of the `presentation-timer` folder** at the repository root, including the hidden `.github/` directory. Use `main` as the branch name. If using another branch, update both the push trigger and deployment condition in `.github/workflows/pages.yml`.
2. Open **Settings → Pages**. Under **Build and deployment → Source**, select **GitHub Actions**.
3. Open **Actions → Deploy Presentation Timer to Pages → Run workflow**, or push a new commit to `main`.
4. After the workflow succeeds, open the deployment URL shown by GitHub.

The workflow runs the tests and publishes the static frontend from `dist/`. No frontend build or package installation is required. Relative asset paths support a repository URL or a custom domain. These files provide a ready-to-use workflow; they do not themselves create or publish a repository.

### What “GitHub Pages hosting” includes

The frontend, bundled PeerJS client, and help pages can all be served by GitHub Pages. Peer connection setup needs no additional service account or user-managed backend.

However, the peer route still uses **external public signaling and STUN/TURN services**. PeerServer Cloud helps the browsers find each other. Data travels directly when possible and may pass through a TURN relay when necessary. Public-service outages or restricted venue networks can prevent a connection. This is not a system running exclusively on GitHub's servers.

Official references: [GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages), [publishing-source settings](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site), [PeerServer Cloud](https://peerjs.com/server/cloud), [PeerJS FAQ](https://peerjs.com/client/faq), and [WebRTC TURN](https://webrtc.org/getting-started/turn-server).

<details>
<summary>Optional: use your own Cloudflare relay</summary>

The Worker can host both the app and its relay. Its D1 store preserves sessions across Worker restarts until expiration.

```sh
npm install
npx wrangler login
npx wrangler d1 create presentation-timer
```

Copy `wrangler.example.jsonc` to `wrangler.jsonc` and replace the database-ID placeholder. Keep the binding named `DB` and `migrations_dir` set to `drizzle`.

```sh
npm run build
npx wrangler d1 migrations apply DB --remote
npx wrangler deploy
```

Open the resulting HTTPS URL on both devices with Server URL empty. To use this relay from a separate GitHub Pages frontend, set its `ALLOWED_ORIGINS` to the frontend's exact origin, such as `https://YOUR-NAME.github.io` without the repository path. Enter the relay's HTTPS origin under **Connect → Server** on both devices. Multiple allowed origins may be comma-separated.

See Cloudflare's [D1 setup guide](https://developers.cloudflare.com/d1/get-started/) and [migration documentation](https://developers.cloudflare.com/d1/reference/migrations/).

</details>

## Verification and limits

Automated tests and browser checks cover the following:

| Area | Verification record |
| --- | --- |
| Automated tests | `npm test` covers timing, proportional bar geometry and marker positions, recorded bells at 0.22-second intervals and rapid manual presses, automatic reset on preset changes, saved-settings migration, connection-method detection, relay and peer synchronization logic, expiry while disconnected or with delayed callbacks, and rejection of reused codes that identify a different session |
| Commands at bell milestones | Checked all 12 combinations of Pause, Reset, preset change and End at the three bell milestones: no unwanted bells. Delayed Start acknowledgements and recovery after failed commands were also checked |
| Bilingual help | Checked names, narrow layouts, language switching, topic links, FAQs, Settings/Connect entry points, and continued timing while help is open |
| Clock and time bar | Checked the hidden phase label before starting, the presentation/reminder/Q&A/overtime colors, and continued overtime counting after the marker reaches the right edge. Only OVERTIME pulses; pausing stops the pulse |
| Relay connection | Connected Timekeeper and Presenter in two browser tabs and checked synchronized time, bar position, Pause/Resume, Reset, and preset changes. End session switches to the ended display and hides the bar |
| Timekeeper layout | No overflow at 1366×768, 1440×900, 1024×768, 768×1024, 390×844, 320×568 and 844×390; clock text, controls and the bar fit within the viewport |
| Presenter layout | No overflow at 1366×768, 1024×768, 768×1024, 320×568 and 844×390; phase labels, digits and the bar fit within the viewport |
| GitHub Pages / PeerJS route | A room registered with PeerServer Cloud and signaling completed with a second browser tab, but the WebRTC data channel could not be established in that environment; **end-to-end peer operation remains unverified** |

Layout checks used browser viewport sizes; relay checks used two tabs in the same browser. Two physically separate devices and physical iPad or Android hardware were not tested.

Before a talk, check the bell through the actual speakers and test the connection on the devices and network you will use. Keep the timer visible and devices awake. Background tabs may be throttled, and sleeping devices cannot reliably send updates or ring bells. Wake lock is requested where supported, but is not guaranteed. See [browser background-tab behavior](https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API#policies_in_place_to_aid_background_page_performance).

## Development

The top-level files in `dist/` are editable frontend source. `timer-core.js` handles timing and bar geometry, `bell-audio.js` plays the bell, `bell-sample.js` contains the bundled recording, and the synchronization modules handle relay and peer connections. PeerJS is pinned to **1.5.5**; retain the included third-party license when redistributing it. See the [PeerJS API](https://peerjs.com/client/api/peer) and [release history](https://github.com/peers/peerjs/releases).

`server/local.mjs` serves the app and local relay. `server/relay.mjs` implements session operations and memory/D1 stores. `worker/index.mjs` is the entry point for an optional Cloudflare Worker deployment.

Run `npm run check` for syntax checks and `npm test` for the JavaScript and ES module tests. `npm run validate:artifact` validates the static frontend for GitHub Pages. These checks require no build, package installation, or hosting-service configuration.

GitHub Pages serves the static files in `dist/` directly. For the optional Cloudflare relay, `npm run build` embeds the frontend and relay into `dist/server/index.js`; then `npm run validate:artifact -- --worker` checks the generated Worker and D1 schema.

For schema changes, run `npm ci`, edit `db/schema.ts`, then run `npm run db:generate`. Commit generated SQL and metadata; do not edit applied migrations.

The app contains no analytics, third-party fonts, or external audio requests. Connected operation exchanges timing and connection information with the selected relay or PeerJS/WebRTC services. Local preferences use browser storage.

## License

[MIT](LICENSE). Copyright © 2026 icetype. Third-party components retain their included licenses.
