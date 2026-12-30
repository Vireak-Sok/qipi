# Qipi

**Qi (七)** means seven in Chinese. **Pi (ពីរ)** means two in Khmer. Seven days make a week; two of them are the weekend, when people can get out and travel. Qipi helps people turn those two days into trips and stories.

This repository is an MVP demo for Cambodia travelers. People can share travel stories from any destination or publish a trip that others can request to join. The Safety area provides emergency numbers, check-ins, trusted contacts, destination search, and temporary location sharing. The social feed supports English (default), Khmer, and Chinese. The deployed demo is [qipi.vercel.app](https://qipi.vercel.app/); local changes are not live until deployed.

## Run locally

Requires Node.js 24, matching the Vercel runtime pinned in package.json ([supported versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions)). Install dependencies, then start the Next.js development server:

```bash
pnpm install
pnpm dev
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173). `npm install` and `npm run dev` work as well. The Next.js API route uses local JSON storage unless the Supabase environment variables are configured.

Local development uses `data/store.json` unless both `SUPABASE_URL` and `SUPABASE_SECRET_KEY` are set. Put local variables in an ignored `.env.local` file, using `.env.example` for the names. Without Auth settings, local development keeps the original browser-token demo flow. To test real sign-in locally, set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` without the secret key; the app then uses Supabase Auth and local JSON data. Add the local URL to Supabase Auth's redirect allowlist if you want email confirmation links to return to localhost.

### Test phone OTP without sending SMS

This repository includes a **local-only** Supabase Auth test number. It does not verify real phone ownership and must not be used for public signups.

1. Start Docker, then run `pnpm supabase:start:otp-test`. The first run downloads the local Supabase containers. This reduced stack starts Auth and the database needed for signup testing.
2. The local-only settings are in the ignored `.env.development.local` file on this machine. For a fresh checkout, copy `API_URL` and `PUBLISHABLE_KEY` from `pnpm supabase status --output env` into that file as `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. Leave `SUPABASE_SECRET_KEY` empty so app data stays in local JSON.
3. Restart `pnpm dev`, open `/signup`, and use **+1 202-555-0100** with OTP **123456**. No SMS is sent. The values are configured in [supabase/config.toml](supabase/config.toml).

Use `pnpm supabase:stop` to stop the local stack. The local config includes a dummy SMS-provider placeholder so Supabase Auth accepts test OTP requests; do not run `supabase config push` with this test configuration. Live phone verification still needs a real SMS provider configured for the hosted Supabase project.

To create a separate admin username and password, run:

```bash
node scripts/create-admin-credentials.mjs
```

The command writes a random password and its scrypt hash to the git-ignored, owner-only `.admin-credentials.local` file. Set `QIPI_ADMIN_USERNAME` and `QIPI_ADMIN_PASSWORD_HASH` from that file in Vercel or `.env.local`, then open [http://127.0.0.1:4173/admin.html](http://127.0.0.1:4173/admin.html). The browser receives a 12-hour signed admin session after login; it does not store the password. Delete the credentials file after securely saving the password. `QIPI_ADMIN_TOKEN` remains an optional recovery method. Existing `QIPI_ADMIN_USER_IDS` allowlisting is also supported by the API for compatibility.

Run the regression tests and production checks:

```bash
pnpm test
pnpm build
pnpm check:production
```

The production check starts the actual built Next.js server against disposable, in-memory Supabase-compatible endpoints. It checks page routes, browser modules, security headers, server-side Auth verification, database writes, image delivery, and deployment file traces. It does not connect to your Supabase project. Add `--keep-open --port=4175` to inspect that isolated production preview in a browser.

## Supabase and Vercel

1. Create a Supabase project. Run [0001_qipi_state.sql](supabase/migrations/0001_qipi_state.sql) in its SQL Editor.
2. In Storage, create a **public** bucket named `qipi-images`, set the maximum file size to **5 MiB**, and allow only `image/jpeg`, `image/png`, and `image/webp`. Then run [0002_qipi_images.sql](supabase/migrations/0002_qipi_images.sql) in the SQL Editor. The policy lets signed-in users upload only to their own profile or trip folder. Public bucket URLs can be viewed by anyone who has them.
3. Run [0003_qipi_chat.sql](supabase/migrations/0003_qipi_chat.sql) and [0004_qipi_safety.sql](supabase/migrations/0004_qipi_safety.sql) in the SQL Editor. The Safety migration creates private tables for trusted contacts, temporary sharing sessions, and check-ins.
4. In Supabase, copy the **Project URL**, **publishable API key** (`sb_publishable_...`), and create a **secret API key** (`sb_secret_...`). The publishable key is returned to the browser for Supabase Auth and Storage uploads; the secret key must stay on the server. Both use the `apikey` header, while signed-in user JWTs use `Authorization` ([Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys)).
5. Import this GitHub repository into Vercel with the **Next.js** framework preset and the repository root as the Root Directory. Use Node.js **24.x**, `pnpm build` as the build command, and the framework's default output directory. Vercel builds the Next.js App Router pages and API route handlers.
6. In Vercel project settings, set `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, and `SUPABASE_PUBLISHABLE_KEY` for Production and Preview, pointing each environment at its intended project. For the separate admin login, set `QIPI_ADMIN_USERNAME` and `QIPI_ADMIN_PASSWORD_HASH` in Production. Optionally set `QIPI_ADMIN_TOKEN` as a recovery method. Redeploy after adding variables. The CSP derives its allowed Supabase origin from `SUPABASE_URL`; no project URL is hardcoded.
7. In Supabase Authentication → URL Configuration, set the Site URL and an allowed redirect URL to `https://qipi.vercel.app/`. Enable the Phone provider and phone confirmations, then configure a real SMS provider for hosted signups ([Supabase phone sign-in setup](https://supabase.com/docs/guides/auth/phone-login)). Keep the Email provider enabled for existing email accounts. New accounts verify by phone OTP, not email confirmation.
8. Optionally set `MAPTILER_PUBLIC_KEY` and `OPENROUTESERVICE_API_KEY` in Vercel for destination search and in-app driving directions. Restrict the MapTiler key to Qipi domains; it is public in `/api/config`. Keep the openrouteservice key server-side. MapTiler's free tier is for development or noncommercial use; a commercial production deployment needs an appropriate plan. Without these keys, Safety shows the current position on an OpenStreetMap pilot embed and links to external destination search.
9. Open the Vercel URL and check `/api/health` for `"storage":"supabase"`, then create an account with a phone number and SMS code, post a test story, and submit a join request from a second account. Check `/admin.html` with an allowed account or your private token.

Use [.env.example](.env.example) as a list of environment variable names. Never commit real keys or prefix the secret/admin variables with `NEXT_PUBLIC_`. Only the publishable key and project URL are returned to the browser. Vercel API and media handlers fail with a service error when configuration is incomplete; they never fall back to writing a local JSON file. Existing projects with both migrations already applied do not need a database migration for this refactor.

## What the demo includes

- An Instagram-inspired community feed for travel stories and optional group trip posts. Explore destinations are derived from member posts; fixed pilot routes are no longer part of the main browsing and posting flow.
- A Settings page for account profile details and English, Khmer, or Chinese language selection.
- Profile photo uploads and optional trip photos use the `qipi-images` Supabase Storage bucket (JPG/PNG/WebP, up to 5 MiB per image).
- Phone/password signup with SMS OTP confirmation, plus email/password sign-in for existing accounts. Guests can browse; members can post trips, request to join, and submit route notes. The server checks each access token with Supabase Auth before these actions. Live phone verification requires a configured SMS provider.
- Trip filtering, shareable links, join requests, host approval or decline, capacity tracking, and trip closure. Account ownership works across devices. Existing pilot trips retain their browser-token controls.
- A shared profile view with posts, follows, owner editing, and the owner's join request status.
- Authenticated one-to-one text chat with an inbox, unread counts, message history, and periodic refresh. Apply [0003_qipi_chat.sql](supabase/migrations/0003_qipi_chat.sql) to Supabase before enabling chat on a hosted project.
- A Safety area with Cambodia emergency call links, private trusted contacts, check-ins, and revocable 15/30/60-minute live location links. A member can send an active location link to an existing Qipi conversation. Location updates require an open, visible browser tab, GPS permission, and connectivity. Qipi does not dispatch emergency responders or automatically alert contacts.
- Destination search through MapTiler and driving instructions through openrouteservice when configured. The destination map uses OpenStreetMap's pilot embed and links to an interactive route map. There is no offline or background turn-by-turn navigation.
- Search results and filters, removable recent-search history, and saved posts in the owner's profile tab. Guest saves stay on the device and are imported to the signed-in account at sign-in.
- An admin dashboard for public posts, comments, member access, reports, route notes, join request status, quiz questions, campaigns, participant export, and an admin action log. It uses the existing `qipi_state` JSONB row, so no new database or migration is needed. Admins cannot read private chats, trusted contacts, or live locations here. Quiz campaigns show one question per Cambodia day and allow one answer per signed-in member each day. A campaign can have a participation goal; prize handling and winner draws are not built.
- Local file-backed demo data in `data/store.json`, created automatically on first run. On Vercel, the same API uses the Supabase row instead of the local file.

The app uses Next.js App Router with JavaScript, React, Tailwind CSS, and a Node.js API runtime. The browser controllers retain the current DOM-based interface inside a React page shell. Supabase remains the shared store in deployed instances, while the local JSON file is available for development. Route guides are planning ideas, not live road, weather, price, or safety information. Travelers should check current conditions before departure.

## Code organization

| Location | Responsibility |
| --- | --- |
| `app/` | Next.js pages, API/media route entry points, and initial theme script |
| `public/app.js` | Application orchestration, navigation, and delegated actions/forms |
| `public/js/` | Shared state, routing, HTTP client, feed/profile/search controllers, image uploads, dropdowns, and skeleton rendering |
| `public/auth.js` | Supabase browser sessions, token refresh, sign-in, signup, and profile updates |
| `public/locales/` | Final English, Khmer, and Simplified Chinese messages |
| `public/css/` | Readable stylesheets imported in their preserved cascade order |
| `src/server/` | Account/trip/community endpoints, validation, ownership checks, HTTP adaptation, and media delivery |
| `src/config.mjs`, `src/runtime-store.mjs` | Runtime environment validation and storage selection |
| `src/store.mjs` | Local atomic writes and Supabase compare-and-swap persistence |
| `src/ui/QipiShell.jsx`, `src/ui/pages/`, `src/ui/components/` | Shared Next shell, page definitions, navigation, headings, and dialogs |
| `public/js/trip-card.js`, `public/js/route-config.js` | Shared trip renderer and URL contracts |
| `src/ui/shell.mjs`, `scripts/generate-shell.mjs` | Generate the standalone HTML from the same page components |

The saved browser keys, public URLs, request/response shapes, and Supabase JSONB data format remain compatible. The synchronous startup script stays separate from application modules so saved themes and first-visit routing can apply before the app renders.

## Progressive web app

Qipi can be installed from a supported browser on HTTPS or localhost. The Settings page provides an install action when the browser exposes one; iPhone and iPad users can use the browser's **Add to Home Screen** command. A service worker caches the public app shell assets and an offline information page. It does not cache API responses, posts, messages, uploads, maps, or live locations, so browsing and sharing still require a connection.

## Demo limits and next step

New posts, requests, messages, and Safety records belong to Supabase Auth accounts. Older pilot trips and requests still use browser-local tokens, so clearing local data can lose control of those older records. Chat and Safety data use separate private relational tables. There is no identity verification, payments, booking, automated SOS, or guaranteed background tracking. The Supabase JSONB row is suitable for a small pilot, but posts and interactions should move to indexed relational tables as usage grows. Before a larger public pilot, add stronger abuse controls, moderation operations, a custom SMTP provider, and a privacy review.

Apply the Safety migration and add the optional map keys before enabling the new production features.

See [the architecture and scaling guide](docs/architecture.md) for component ownership, dynamic slugs, Saved behavior, chat data boundaries, and remaining database migration work.
