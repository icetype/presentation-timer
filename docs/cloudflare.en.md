# Run your own Cloudflare synchronization relay

[日本語](cloudflare.ja.md) · English · [README](../README.en.md)

A relay server can sync the timer when venue Wi-Fi blocks direct connections between devices.

**If an organizer has given you a relay URL**, go straight to [connecting the lectern and the timekeeper’s device](#connect). **If you are setting up the relay**, start with step 1. You will create a relay with Cloudflare Workers and D1 and check that the venue network allows HTTPS access to its URL.

Start with a free account and its included `workers.dev` URL. See [Free allowances and everyday use](#free-allowances-and-everyday-use) for usage limits.

## 1. Prepare your account and computer

1. Create a [Cloudflare account](https://dash.cloudflare.com/sign-up) and use Workers Free. No credit card is required to get started for free. Enable two-factor authentication for the account.
2. Install a currently supported LTS release of [Node.js](https://nodejs.org/). This project requires version 22.13 or later.
3. Download and extract the latest complete project. Open a terminal in **the folder containing `package.json`**, not inside `dist`.
4. Run the commands below.

```sh
npm ci
npx wrangler login
```

When the browser opens, sign in with the Cloudflare account you want to use. Run all subsequent commands from the same project folder.

## 2. Create the D1 database

Run this once for the initial setup:

```sh
npx wrangler d1 create presentation-timer --no-update-config
```

Copy the **`database_id`** printed in the output. You will need it in the next step.

If a database with that name already exists, keep it. Find its ID with the following command and reuse it:

```sh
npx wrangler d1 list
```

## 3. Create the configuration file

In your file manager, **duplicate `wrangler.example.jsonc` and name the copy `wrangler.jsonc`.** If you already have a configured `wrangler.jsonc`, continue using that file.

Open `wrangler.jsonc` in a text editor, replace `REPLACE_WITH_YOUR_D1_DATABASE_ID` with the ID from the previous step, and save it.

If you use the public app, the other settings are ready to use.

To also use a copy hosted on your own GitHub Pages account, add its origin to `ALLOWED_ORIGINS`. Separate multiple origins with commas, for example `https://icetype.github.io,https://YOUR-ACCOUNT.github.io`. **Do not include a path such as `/presentation-timer/`, or a trailing `/`.** Connections from the app hosted on the relay's own origin are allowed automatically.

Keep Cloudflare API tokens and passwords out of project files and GitHub uploads.

## 4. Build and validate

```sh
npm run check
npm test
npm run build
npm run validate:artifact -- --worker
npx wrangler deploy --dry-run
```

Continue when all commands finish without errors. Nothing has been published at this stage.

## 5. Prepare the database and deploy

```sh
npx wrangler d1 migrations apply DB --remote
npx wrangler deploy
```

If prompted to confirm the migrations, check that the target is the database you created, then continue. **Include `--remote`.** Without it, migrations apply only to the development database on your computer.

Copy the URL printed after deployment, in the form **`https://presentation-timer.<your-subdomain>.workers.dev`**. If prompted to configure a subdomain, follow the instructions shown.

In a browser, open that URL with **`/api/health`** appended and check that the response includes `"ok": true`. Then connect the two devices as described below.

<a id="connect"></a>

## 6. Connect from the GitHub Pages app

1. **At the lectern**, open the [public Presentation Timer app](https://icetype.github.io/presentation-timer/) or your own GitHub Pages copy.
2. Enter the Worker’s HTTPS URL under **Connect → Server**, then select **Presenter** to show the QR code. Use the base URL without `/api` or `/api/health`.
3. **On the timekeeper’s device**, scan the lectern QR code or open the invitation sent from the lectern using **Copy link**. The QR code and invitation link include the relay URL.
4. Try **Start → Pause → Resume** on the timekeeper’s device and check that the lectern display follows. Select **Reset** to prepare for the first talk.

If already connected, wait until between talks, then select **End session** on the timekeeper and **Leave** on the presenter before configuring the relay. If the Timekeeper is ready first, enter the Worker URL there, select **Timekeeper**, and scan its QR code at the lectern.

If the timer won’t open in your iPhone’s QR code reader, open the same invitation link in Safari.

### Connect with a six-digit code

For initial connections, handovers, and reconnections, enter the same relay URL under **Connect → Server** on the device entering the code. Then enter the six-digit code under **Join with a code** and select **Join**.

### Use the app hosted on Cloudflare

You can also open the Worker's HTTPS URL itself on both devices. In that case, **leave Server empty** and create or join a session as usual. The app automatically selects the relay hosted alongside it.

To preconfigure your GitHub Pages app for a venue, set the `content` of the `presentation-timer-relay` meta tag in `dist/index.html` to your Worker’s HTTPS URL. Both devices then start with the same relay. A server preference already saved by the Timekeeper takes precedence.

## Free allowances and everyday use

Start, pause, and reset changes normally take up to about two seconds plus network delay to appear on the presenter. **Both screens use the same time reference, and the timer keeps advancing between updates.**

Updates are requested about every two seconds: **two devices connected for eight hours make roughly 28,800 periodic requests.** Connections, controls, page loads, and other traffic add to the total. Requests continue while paused or waiting to start if the session remains connected. Select **End session** when sharing is finished, or **Reset** for the next talk using the same connection.

Verified December 7, 2026: [Workers Free allows](https://developers.cloudflare.com/workers/platform/limits/) **100,000 requests per day across the account**. The allowance resets at 00:00 UTC, or 09:00 in Japan. Other rooms using the relay and other Workers in the same account share this allowance. Synchronization requests fail when the free limit is reached. Check usage in the Cloudflare dashboard.

[D1's free allowances](https://developers.cloudflare.com/d1/platform/pricing/) include 5 million rows read and 100,000 rows written per day across the account. [Storage limits](https://developers.cloudflare.com/d1/platform/limits/) are 500 MB per database and 5 GB across the account.

### Stored data and access

- Preset names and timer state are stored on Cloudflare. Sessions expire 24 hours after creation. Expired records are removed automatically.
- Display codes and links grant access to view the timer. Timekeeper invitation, handover, and recovery QR codes or links are used to connect as the timekeeper.
- The relay has no user sign-in restriction. `ALLOWED_ORIGINS` does not fully prevent use by other people or excessive traffic, which can consume the free allowance. If you share the relay with the general public, consider restricting who can use it or adding further access controls.

This setup is intended for a small personal relay within the free allowances. Before the event, check that the venue can reach Cloudflare and that the devices remain awake and synchronized.

## Updating

For elapsed-time adjustments and display counts across handovers, update both the timer and the relay to this version. This update does not change the D1 schema.

**Keep your existing `wrangler.jsonc` and D1 database.** Do not recreate the database or copy the template over your settings. After updating the source, run:

```sh
npm ci
npm run check
npm test
npm run build
npm run validate:artifact -- --worker
npx wrangler deploy --dry-run
npx wrangler d1 migrations apply DB --remote
npx wrangler deploy
```

If you maintain your own GitHub Pages copy, publish the updated `dist` files there too. Reload both devices between talks. To change settings, such as adding another allowed origin, edit `wrangler.jsonc` and redeploy. Changes made only in the dashboard may be overwritten by the local configuration on the next deployment.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| `database already exists` | Run `npx wrangler d1 list` and use the existing ID. |
| `/api/health` returns 503 | Check that the binding is `DB`, the `database_id` is correct, and `migrations apply DB --remote` has been run. |
| Connections from GitHub Pages are rejected | Check that `ALLOWED_ORIGINS` includes the app's origin (`https://icetype.github.io` for the public app), without a path or trailing `/`. Redeploy after changing it. |
| Entering the six-digit code does not connect | When using GitHub Pages, check that both Server fields use the same HTTPS URL. Leaving only one empty selects different connection methods. You can also use Copy link. |
| An update does not appear | Rebuild and redeploy the Worker, update your own GitHub Pages copy if you maintain one, and reload both devices. |
| The session limit is reached | Up to 1,000 sessions can be stored. End unused sessions from their original timekeeper, or wait for expired records to be removed automatically. |
| Error 1027 or the free allowance is exhausted | Check account-wide usage in Cloudflare. Relay synchronization remains unavailable until the allowance resets. |
| The relay is unreachable on venue Wi-Fi | The venue firewall may also block access to the relay, even if you run it yourself. If that happens, **try connecting over mobile data.** |

## Official references

- [Workers setup](https://developers.cloudflare.com/workers/get-started/guide/)
- [D1 commands and migrations](https://developers.cloudflare.com/d1/wrangler-commands/)
- [Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/)
- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), and [D1 limits](https://developers.cloudflare.com/d1/platform/limits/)
