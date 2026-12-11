# Headshot Lab

Free Fire sensitivity and HUD pack store. React + Tailwind frontend, zero-dependency Node server, installable as a phone app (PWA).

## Run it
```
ADMIN_PASSWORD=your-strong-password node server.js
```
Open http://localhost:3000. Needs Node 18 or newer. No `npm install`.

## Settings (environment variables)
| Variable | Meaning |
|---|---|
| `ADMIN_PASSWORD` | Admin login password. Set this before going live. |
| `PORT` | Port to listen on. Default 3000. |
| `DATA_DIR` | Folder for `db.json` (packs, orders, UPI ID). Default `./data`. Keep it on a disk that survives restarts. |
| `AUTO_UNLOCK` | `true` (default): settings unlock as soon as a 12-digit UTR is submitted, and you can reject the order later to lock it again. `false`: settings stay locked until you press Approve. |
| `UPI_ID` | UPI ID used the first time the server starts. Change it later in the admin panel. |
| `SECRET` | Optional. Signs admin sessions. Defaults to a value derived from the password. |

## Go live
- **Render:** push this folder to GitHub, create a Blueprint from `render.yaml`, set `ADMIN_PASSWORD`. The paid plan is needed for the persistent disk. Free plans lose `db.json` on every restart.
- **Any VPS:** `ADMIN_PASSWORD=... DATA_DIR=/var/lib/headshot-lab node server.js` behind Nginx or Caddy with HTTPS. HTTPS is required for the "Add to Home screen" install.

## Admin panel
Scroll to the footer and press **Admin panel**, then log in. You can see every order, Approve or Reject it, add packs, delete packs and change the UPI ID.

## Before taking real money
1. **Payments are not verified automatically.** The server accepts any 12-digit UTR (a repeated UTR is refused). Check your UPI app or bank statement for each order and press Reject on any that did not arrive. For automatic verification use a payment gateway such as Razorpay or Cashfree. Their webhook can flip the order to Approved.
2. **Set `AUTO_UNLOCK=false`** if you want buyers to wait for your approval.
3. **Replace the QR placeholder** in `public/index.html` (the `QR` component) with an `<img>` of your own UPI QR.
4. **Back up `data/db.json`.** It holds all orders and packs.
5. Sensitivity values are never sent to the browser until an order exists, but anyone who buys can share them. That cannot be prevented.

## Files
- `server.js` API, admin auth, storage, static hosting
- `seed-packs.json` the six starter packs, loaded on the first run
- `public/` the app (`index.html`), PWA manifest, service worker and icons
