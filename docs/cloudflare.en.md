# Run your own Cloudflare synchronization relay

[日本語](cloudflare.ja.md) · English · [README](../README.en.md)

You can keep using [Presentation Timer on GitHub Pages](https://icetype.github.io/presentation-timer/) while synchronizing two devices through your own Cloudflare Workers and D1 relay. Both devices connect to the relay over HTTPS, so they can synchronize on Wi-Fi that prevents direct communication between devices. The venue must still allow connections to the relay.

Start with a free account and its included `workers.dev` URL. No domain purchase, always-on Ubuntu computer, or router port forwarding is required. The same app is also served from Cloudflare.

## 1. Prepare your account and computer

1. Create a [Cloudflare account](https://dash.cloudflare.com/sign-up) and use Workers Free. No credit card is required to get started for free. Enable two-factor authentication for the account.
2. Install a currently supported LTS release of [Node.js](https://nodejs.org/). This project requires version 22.13 or later.
3. Download and extract the latest complete project. Open a terminal in **the folder containing `package.json`**, not inside `dist`.
4. Run the commands below. The included lockfile installs the specified version of Wrangler, the deployment tool, along with the other dependencies.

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

Copy the **`database_id`** printed in the output. `--no-update-config` prevents automatic changes to configuration files; you will use the included template in the next step.

If a database with that name already exists, keep it. Find its ID with the following command and reuse it:

```sh
npx wrangler d1 list
```

## 3. Create the configuration file

In your file manager, **duplicate `wrangler.example.jsonc` and name the copy `wrangler.jsonc`.** If you already have a configured `wrangler.jsonc`, continue using that file.

Open `wrangler.jsonc` in a text editor, replace `REPLACE_WITH_YOUR_D1_DATABASE_ID` with the ID from the previous step, and save it.

The following settings are ready to use:

| Setting | Value and purpose |
| --- | --- |
| `name` | `presentation-timer`. Forms part of the public URL. |
| `main` | `dist/server/index.js`. The program generated in the next step. |
| `binding` | `DB`. Keep this name unchanged. |
| `migrations_dir` | `drizzle`. Uses the included database definitions. |
| `workers_dev` | `true`. Enables the included HTTPS URL. |
| `triggers.crons` | `0 * * * *`. Removes expired session records every hour. |
| `ALLOWED_ORIGINS` | `https://icetype.github.io`. Allows connections from the public GitHub Pages app. |

To also use a copy hosted on your own GitHub Pages account, add its origin to `ALLOWED_ORIGINS`. Separate multiple origins with commas, for example `https://icetype.github.io,https://YOUR-ACCOUNT.github.io`. **Do not include a path such as `/presentation-timer/`, or a trailing `/`.** Connections from the app hosted on the relay's own origin are allowed automatically.

`wrangler.jsonc` and local secret files are excluded from Git tracking. You do not need to put Cloudflare API tokens or login credentials in the source or browser code.

## 4. Build and validate

```sh
npm run check
npm test
npm run build
npm run validate:artifact -- --worker
npx wrangler deploy --dry-run
```

Continue when these commands finish without errors. `--dry-run` checks the deployment files without publishing them. Run `npm run build` each time so the Worker includes the latest app and both help languages.

## 5. Prepare the database and deploy

```sh
npx wrangler d1 migrations apply DB --remote
npx wrangler deploy
```

If prompted to confirm the migrations, check that the target is the database you created, then continue. **Include `--remote`.** Without it, migrations apply only to the development database on your computer.

Copy the URL printed after deployment, in the form **`https://presentation-timer.<your-subdomain>.workers.dev`**. If prompted to configure a subdomain, follow the instructions shown.

In a browser, open that URL with **`/api/health`** appended and check that the response includes `"ok": true`. This checks the D1 connection and required table and columns. Then test the actual two-device connection as described below.

## 6. Connect from the GitHub Pages app

**Use the latest app version and reload the page on both devices before connecting.** If you maintain your own GitHub Pages copy, publish the updated `dist` files first. Older browser code keeps its older polling interval. Update the app or switch connection methods between talks.

1. Open the **[public Presentation Timer app](https://icetype.github.io/presentation-timer/)** on both devices, or use the same URL of your own GitHub Pages copy on both.
2. On the timekeeper, open **Connect → Server** and enter the Worker's HTTPS URL. **Do not append `/api` or `/api/health`.** Select **Create session**.
3. On the presenter, enter the same URL under **Connect → Server**, then **Join** with the six-digit code shown on the timekeeper. Alternatively, open the timekeeper's **Copy link** on the presenter; the link supplies the relay URL and session information automatically.
4. Try **Start → Pause → Resume** on the timekeeper and check that the presenter follows. Changes normally take up to about two seconds plus network delay to appear. After checking, press **Reset** to prepare for the first talk.

The Server field has no separate Save button: its value is used when you select Create session or Join. The field is hidden during an active session. To switch from another connection method, select **End session** on the timekeeper and **Leave** on the presenter before configuring the relay. The server address is not a permanent setting that applies to every new tab.

### Use the app hosted on Cloudflare

You can also open the Worker's HTTPS URL itself on both devices. In that case, **leave Server empty** and create or join a session as usual. The app automatically selects the relay hosted alongside it.

## Free allowances and everyday use

In relay mode, each device requests the next state **two seconds after receiving a response**. Countdown, overtime, and automatic phase changes continue locally between requests. Start, pause, and reset commands are sent immediately and appear on the presenter at its next refresh. Both screens use the same time reference, so the presenter catches up when an update arrives. After communication failures, retries back off to 4, 8, 16, and then a maximum of 30 seconds.

| Time with two devices connected | Estimated periodic requests |
| --- | ---: |
| 3 hours | 10,800 |
| 6 hours | 21,600 |
| 8 hours | 28,800 |
| 24 hours | 86,400 |

These estimates exclude response waiting time. Initial connection requests, commands, page delivery, and other traffic add to the total. Polling continues while paused or waiting for the next talk if the session remains connected. Select **End session** when sharing is finished. To start the next talk with the same connection, Reset is enough.

As of December 3, 2026, Workers Free allows **100,000 requests per day across the account**. The allowance resets at 00:00 UTC, or 09:00 in Japan. Other rooms using the relay and other Workers in the same account share this allowance. Synchronization requests fail when the free limit is reached. Check usage in the Cloudflare dashboard.

D1's free allowances include 5 million rows read per day, 100,000 rows written per day, and 500 MB per database. Normal timer polling does not write to the database.

### Stored data and access

- Sessions become unusable 24 hours after creation. Expired records are deleted by the hourly job and when a new session is created. Cron changes can take time to propagate.
- The relay stores **at most 1,000 sessions**. At the limit, it rejects new sessions while existing sessions remain usable. This limit does not mean that 1,000 simultaneous sessions fit within the free allowance.
- The six-digit code grants viewing access. Control requires a separate secret key. Preset names and timer state are stored on Cloudflare.
- CORS allowed-origin settings and the session cap do not authenticate users or fully prevent excessive traffic. Anonymous session creation and lookups can still consume the free allowance. If you offer the relay to the general public, consider restricting who can use it or adding further access controls.

This setup is intended for a small personal relay within the free allowances. Before the event, check that the venue can reach Cloudflare and that the devices remain awake and synchronized.

## Updating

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

If you maintain your own GitHub Pages copy, publish the updated `dist` files there too. Reload both devices between talks. To change `ALLOWED_ORIGINS` or the Cron schedule, edit `wrangler.jsonc` and redeploy. Changes made only in the dashboard may be overwritten by the local configuration on the next deployment.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| `database already exists` | Run `npx wrangler d1 list` and use the existing ID. |
| `/api/health` returns 503 | Check that the binding is `DB`, the `database_id` is correct, and `migrations apply DB --remote` has been run. |
| Connections from GitHub Pages are rejected | Check that `ALLOWED_ORIGINS` includes the app's origin (`https://icetype.github.io` for the public app), without a path or trailing `/`. Redeploy after changing it. |
| Entering the six-digit code does not connect | When using GitHub Pages, check that both Server fields use the same HTTPS URL. Leaving only one empty selects different connection methods. You can also use Copy link. |
| The old polling frequency or interface remains after an update | Rebuild and redeploy the Worker, update your own GitHub Pages copy if you maintain one, and reload both devices between talks. |
| The session limit is reached | End unused sessions from their original timekeeper. Expired-record cleanup also frees capacity. |
| Error 1027 or the free allowance is exhausted | Check account-wide usage in Cloudflare. Relay synchronization remains unavailable until the allowance resets. |

## Official references

- [Workers setup](https://developers.cloudflare.com/workers/get-started/guide/)
- [D1 commands and migrations](https://developers.cloudflare.com/d1/wrangler-commands/)
- [Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/)
- [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), and [D1 limits](https://developers.cloudflare.com/d1/platform/limits/)
- [workers.dev](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/): lets you start without a custom domain. Cloudflare recommends custom domains or routes for critical production use.
