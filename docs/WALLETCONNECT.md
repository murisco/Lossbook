# WalletConnect mobile signing — 2-minute setup (Opeyemi)

LossBook's wallet picker supports every preference:

- **Desktop extensions:** Varial Wallet (formerly Freighter), xBull, Lobstr signer extension
- **Web wallet:** Albedo (popup, no extension)
- **Mobile apps:** WalletConnect — Varial, Lobstr, xBull and other Stellar apps sign deposits/pause from the phone (QR on desktop, deep-link tap on mobile)
- **Fallback:** view-only address paste (balance/Friendbot/preview, clearly labelled, cannot sign)

Everything except mobile-app signing works with zero setup. WalletConnect
needs a **Reown project ID** — a free, public client identifier (not a
secret; you allowlist your site's origin in the dashboard).

## Create the project ID (2 minutes)

1. Open https://cloud.reown.com and sign up / sign in (free).
2. **Create project** → name it `LossBook` → choose **AppKit / WalletConnect** (any web app type is fine).
3. Copy the **Project ID** shown on the project page.
4. In the project settings, allowlist the origin:
   `https://lossbook-production.up.railway.app`
5. Open https://railway.app → project **lossbook-stellar** → service **lossbook** → **Variables** → **New Variable**:
   - Name: `REOWN_PROJECT_ID`
   - Value: paste the project ID
6. Click **Add**, then **Deploy** when Railway prompts.
7. Open the live site on your iPhone → **Connect Wallet** → **Mobile wallet app (WalletConnect)** → tap to open Varial (set to **Testnet**) → approve. Then deposit 1 test XLM and approve the signature in the app.

Notes:

- The server exposes the ID at `GET /api/config` (public by design). Never
  put a secret key in a `REOWN_*`/`WALLETCONNECT_*` variable.
- Chain is pinned to `stellar:testnet`, method `stellar_signXDR`. The wallet
  app must be switched to Testnet or approval/signing will fail with a
  clear error on the site.
- If the variable is absent, the picker shows an honest "needs setup" state
  and desktop/view-only flows keep working.
