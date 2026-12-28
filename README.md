# SmartPlug Hub

A web-based controller for smart plugs and power strips. Supports multiple protocols (Kasa, MiIO, Tuya) through a unified API and admin panel.

## Requirements

- Python >= 3.12
- [uv](https://docs.astral.sh/uv/) package manager
- Linux: network scanning and MiIO/Tuya discovery read interfaces via `ioctl` and MACs from
  `/proc/net/arp`, so they don't work on macOS or Windows

## Quick Start

```bash
# Install dependencies
uv sync

# Configure admin token
cp config/settings.toml.example config/settings.toml
# Edit config/settings.toml and set a strong token

# Run the server
uv run smartplug-hub

# Open http://localhost:8000
# Admin panel at http://localhost:8000/admin
```

Options:

```text
--host HOST    Address to listen on (default: 0.0.0.0, all interfaces)
--port PORT    Port to listen on (default: 8000)
--debug        Enable debug logging for app.* loggers
```

## Configuration

### `config/settings.toml`

```toml
[admin]
token = "change-me-to-a-strong-secret"
```

This token is required to access the admin panel at `/admin`.

### Adding Devices

Devices and accounts are managed through the admin panel at `/admin` — no config files needed.

**Scan Network**: click *Scan* at the top of the admin panel to discover Kasa, MiIO, and Tuya devices on every local network interface. Results are grouped by subnet and show type, model, IP, and MAC. Click *+ Add* on any row to immediately register the device. Click the device card to open its detail panel and set a name, group, or credentials.

Group colors are assigned automatically and stored in SQLite. New groups use the least-used of 12 colors. Removing the last device from a group releases its color. Ungrouped devices use gray.

#### Finding your Kasa device MAC and credentials

```bash
uv run kasa discover
```

Devices that speak the encrypted **KLAP** protocol need TP-Link account credentials — enter them in the device's **Kasa** section in the detail panel. This includes newer models (EP25, KP125M, etc.) and older ones on recent firmware, e.g. an HS300 on fw 1.1.2 after a reboot, unless *Third-Party Compatibility* is enabled for it in the Kasa app. Devices on the legacy protocol work without authentication.

The email is sent lowercased: devices are bound to the lowercase form of the account email and the KLAP handshake is case-sensitive.

#### Finding your MiIO device token and ID

MiIO requires a 32-character hex token and a numeric device ID.

- **Token**: visible in plaintext on **unprovisioned** devices via UDP discovery. For already-provisioned devices (token shows as `ffffffffffffffffffffffffffffffff`), use [Xiaomi Cloud Tokens Extractor](https://github.com/PiotrMachowski/Xiaomi-cloud-tokens-extractor) to retrieve it.
- **Device ID**: returned alongside the token during discovery.

#### Finding your Tuya device ID and local key

Tuya requires a **Device ID** (gwId) and a **Local Key** (16-character encryption key).

**Recommended**: use the tinytuya wizard — it fetches both automatically from the Tuya cloud:

```bash
uv run python -m tinytuya wizard
```

You will need a [Tuya IoT Platform](https://iot.tuya.com) developer account with an API Key and API Secret. The wizard writes `devices.json` containing the Device ID (`id`) and Local Key (`key`) for every device linked to your account.

> **Note**: Scan Network pre-fills the Device ID from the UDP discovery response. The Local Key is never transmitted over the network — it must be retrieved via the wizard or the Tuya IoT Platform web UI.

## Architecture

### Module Structure

```text
smartplug-hub/
├── app/
│   ├── backends/
│   │   ├── kasa.py          # Kasa backend — persistent TCP, reconnects on demand
│   │   ├── miio.py          # MiIO backend — stateless UDP
│   │   └── tuya.py          # Tuya backend — local encrypted LAN (tinytuya)
│   ├── admin/
│   │   ├── auth.py          # Bearer token authentication
│   │   ├── router.py        # Admin API routes
│   │   └── service.py       # Admin CRUD operations (pure functions)
│   ├── __main__.py          # Entry point (uv run smartplug-hub)
│   ├── command_queue.py     # Per-device command serialization with session lifecycle
│   ├── core.py              # DeviceBackend ABC, DeviceConfig, DeviceState, exceptions
│   ├── db.py                # SQLite layer (devices, outlet names, outlet tokens)
│   ├── migrate.py           # Applies Alembic migrations at startup
│   ├── migrations/          # Alembic environment and versions/ (one file per schema change)
│   ├── device_service.py    # Runtime state: polling, command dispatch, SSE broadcast
│   ├── logging.py           # Rich handler + library log suppression
│   ├── main.py              # FastAPI app, public API, SSE, lifespan
│   └── schemas.py           # Pydantic request/response models
├── alembic.ini              # Alembic CLI settings (for creating migrations)
├── config/
│   ├── settings.toml        # Admin token (create from example)
│   └── settings.toml.example
├── data/
│   └── smartplug.db         # SQLite database (auto-created)
├── scripts/                 # Manual hardware check scripts (kasa/, miio/), not automated tests
├── static/
│   ├── index.html           # Main web UI
│   ├── index.js             # Main page wiring (ES modules)
│   ├── admin.html           # Admin panel
│   ├── admin.js             # Admin panel wiring
│   ├── style.css
│   ├── vendor/              # Bootstrap 5.3.2 + Bootstrap Icons 1.11.3 (served locally, no CDN)
│   └── js/
│       ├── common.js        # Shared esc() and request() (JSON fetch + errors)
│       ├── api.js           # Public API calls
│       ├── devices.js       # Device card rendering
│       ├── notifications.js # Toast + notification bell
│       ├── sse.js           # SSE connection with auto-reconnect
│       ├── token-cache.js   # Remembers entered outlet/device tokens for 15 min
│       └── admin/
│           ├── api.js       # Admin API calls
│           ├── auth.js      # Token login + sessionStorage
│           └── devices.js   # Device cards, scan results, detail panel
└── pyproject.toml
```

### Connection Strategy (Kasa)

Kasa devices use **short-term persistent connections** managed per device:

- Connects on the first command (not at startup)
- The protocol (legacy XOR on port 9999, or KLAP v1/v2 over HTTP) is detected by unicast
  discovery on first connect and reused; it is re-detected if a connection fails, e.g. after
  toggling *Third-Party Compatibility*
- IOT devices advertising KLAP login version 2 (HS300 fw 1.1.2 and others) get the v2
  handshake, which python-kasa 0.10.2 doesn't select for them yet (upstream PR #1731)
- Back-to-back commands reuse the existing connection
- After 20 seconds of idle, the connection is deterministically closed — well under the
  60s poll interval, so polling always re-establishes a fresh connection each cycle
  instead of holding one open indefinitely
- Connects to the last known IP; if it fails (or now answers as another device), the device is
  marked offline — no automatic rediscovery
- Broadcast discovery runs only when no IP is known (a newly added device), or on
  `POST /api/v1/devices/{id}/refresh`; if it finds nothing, the last known IP is kept

### Connection Strategy (MiIO)

MiIO devices use **stateless UDP** — each command is an independent encrypted packet:

- Every command opens a UDP socket, sends the request, and closes immediately
- Sends to the last known IP; on failure the device is marked offline
- Broadcast discovery runs only when no IP is known (new device), or on `POST /refresh`

### Connection Strategy (Tuya)

Tuya devices use **local encrypted LAN protocol** via [tinytuya](https://github.com/jasonacox/tinytuya):

- Each command opens a TCP connection to the device's last known IP, sends the encrypted payload, and closes
- Broadcast discovery runs only when no IP is known (new device), or on `POST /refresh`. It
  searches the device's broadcast subnet only, matches the reply by `tuya_device_id` (gwId) and
  returns as soon as the device answers; the reply's MAC must match the device's
- Protocol v3.5 with session key negotiation using the device's local key
- Requires `tuya_device_id` (gwId) and `tuya_local_key` set on the device record

### Scan Strategy (Tuya)

Tuya discovery listens on UDP ports 6666, 6667 and 7000. Devices on protocol v3.1 to v3.4
broadcast their discovery packet on their own every few seconds; v3.5 devices only answer a
request, which is sent to port 7000 every 6 seconds using tinytuya's hardcoded `udpkey`. A scan
listens for 7 seconds, so the request goes out twice in case one is lost. The response includes
`gwId` (Device ID), `productKey`, and `version` — no credentials needed. The device's MAC comes
from ARP; a device whose MAC can't be resolved is logged and left out. The Local Key is not in
the response and must be entered manually from the Tuya IoT Platform.

The listening sockets set both `SO_REUSEADDR` and `SO_REUSEPORT`, so discovery can share these
ports with other Tuya tools on the same host (tinytuya-based ones use `SO_REUSEPORT`).

### Database Migrations

The schema is managed with [Alembic](https://alembic.sqlalchemy.org/). On startup the app applies
any pending migration from `app/migrations/versions/` to `data/smartplug.db` in one transaction,
so a failing migration leaves the database unchanged. A database created before Alembic is
recognised and adopted automatically, keeping its data.

To change the schema, edit the models in `app/db.py`, then generate a migration and commit it
with the change:

```bash
uv run alembic revision --autogenerate -m "add device nickname"
```

Autogenerate compares the models with your local `data/smartplug.db`, so start the app once
first to bring it up to date. Review the generated file: added and removed columns are detected,
but a renamed column shows up as a drop plus an add, which would lose its data. Edit it into
`batch_op.alter_column(..., new_column_name=...)` instead. A new non-nullable column also needs a
`server_default=...` in the migration (see `0002_add_device_is_hidden.py`): a model default only
applies to new rows, and SQLite refuses to add a NOT NULL column without one. SQLite can't alter most things in
place, so migrations run in batch mode, which rebuilds the table.

`uv run alembic check` reports whether the models and the database have drifted apart. If a
database is newer than the code (for example after checking out an older commit), startup stops
with `Can't locate revision` instead of touching it.

### Command Queue

Each device has its own `DeviceQueue` that serializes *every* backend operation for that
device — power commands, hardware rename, forced refresh, and the periodic background
poll all go through the same queue, so exactly one is ever talking to the device at a time:

- Deduplicates identical pending power commands (e.g. two rapid "turn on" clicks)
- Rate-limits commands per backend (`command_interval`)
- For stateful backends (Kasa): holds the TCP connection open between back-to-back operations
- After each command, re-reads device state and broadcasts via SSE

### Real-time Updates (SSE)

The frontend subscribes to `GET /api/v1/events` (Server-Sent Events). State changes — from commands, refresh, or background polling — fan out immediately to all connected clients via a per-subscriber `asyncio.Queue`. The background loop polls all devices every 60 seconds to detect external state changes (physical button presses, Kasa app).

## API Reference

All public endpoints are under `/api/v1/`. Admin endpoints are under `/admin/api/` and require `Authorization: Bearer <token>`.

### Public Endpoints

| Method  | Path                           | Description                                     |
|---------|--------------------------------|-------------------------------------------------|
| `GET`   | `/api/v1/devices`              | Cached status of all devices (zero I/O)         |
| `GET`   | `/api/v1/devices/{id}`         | Single device cached status                     |
| `PATCH` | `/api/v1/devices/{id}`         | Control device (on/off), blocks until complete  |
| `POST`  | `/api/v1/devices/{id}/refresh` | Force rediscovery for offline device            |
| `GET`   | `/api/v1/events`               | SSE stream — push on change, 5s keepalive       |

### Device Object

```json
{
  "id": "a1b2c3d4",
  "name": "Living Room Strip",
  "type": "kasa",
  "group_name": "Living Room",
  "model": "KP303",
  "is_strip": true,
  "is_online": true,
  "is_on": true,
  "has_token": false,
  "last_updated": "2024-01-15T10:30:00+00:00",
  "watts": 42.5,
  "outlets": [
    { "outlet_id": "abc123", "name": "Outlet 1", "is_on": true, "watts": 42.5, "has_token": true },
    { "outlet_id": "def456", "name": "Outlet 2", "is_on": false, "watts": 0.0, "has_token": false }
  ]
}
```

`GET /api/v1/devices` returns a flat array of device objects. `is_on`, `outlets`, and `watts` are `null` until the first successful poll. `watts` is instantaneous power in watts; `null` if the device does not support energy monitoring. `has_token` indicates whether a token is required to control the device or outlet.

### PATCH /api/v1/devices/{id}

Control a device or a single outlet. Blocks until the operation completes (or fails).

Request body:

```json
{ "outlet_id": "abc123", "on": true, "token": "secret" }
```

| Field       | Required | Description                                                  |
|-------------|----------|--------------------------------------------------------------|
| `on`        | Yes      | `true` to turn on, `false` to turn off                       |
| `outlet_id` | Strips   | Outlet to control; required for power strips, omit otherwise |
| `token`     | No       | Required if the device or outlet has an access token set     |

Response (200): updated device object.

Error codes: `400` power strip without `outlet_id`, `403` missing or invalid token, `404` device or outlet not found, `502` device reachable but rejected the command, `503` device offline.

### POST /api/v1/devices/{id}/refresh

Queued behind any in-flight command for the device, then closes the connection and rediscovers the device by broadcast. Useful when a device changes IP address. If discovery finds nothing, the last known IP is kept.

Returns the updated device object. Returns `503` if the device is still unreachable after rediscovery, or `502` if it answered but rejected the request.

### GET /api/v1/events

Server-Sent Events stream. Each event is a JSON array of all device objects (same shape as `GET /api/v1/devices`). A `: keepalive` comment is sent every 5 seconds when idle.

### Access Tokens (Admin)

Devices and individual outlets can be protected with an optional access token. When set, every `PATCH /api/v1/devices/{id}` request must include the correct `token` field or the server returns `403`.

Power strips have no device token — protect each outlet instead. Whole-strip commands are
rejected (`400`), so a strip can only be switched one outlet at a time.

Tokens are managed via the admin panel or the admin API (requires `Authorization: Bearer <admin-token>`):

| Method  | Path                                            | Body                               |
|---------|-------------------------------------------------|------------------------------------|
| `PATCH` | `/admin/api/devices/{id}`                       | `{ "device_token": "secret" }`     |
| `PATCH` | `/admin/api/devices/{id}/outlets/{oid}/token`   | `{ "token": "secret" }`            |

Send `null` (or an empty string) to clear a token.

### Updating a Device (Admin)

`PATCH /admin/api/devices/{id}` is a partial update: only the fields present in the body change,
and `null` or `""` clears a field. Accepted fields are `name`, `group_name`, `device_token`,
`is_hidden` (`true` / `false`, never cleared), `broadcast` (an IPv4 address, never cleared),
plus the credentials for the device's type — `kasa_username` / `kasa_password`, `miio_id` /
`miio_token`, or `tuya_device_id` / `tuya_local_key` / `tuya_product_id`. A field for another
type returns `400`. Changing credentials takes effect immediately: the device reconnects with
them without losing its current state. A new `broadcast` is used the next time the device is
discovered: when no IP is known, or on `POST /api/v1/devices/{id}/refresh`.

### Hidden Devices (Admin)

Setting `is_hidden: true` removes a device from the public side entirely: it is left out of
`GET /api/v1/devices` and the SSE stream, and every `/api/v1/devices/{id}` endpoint answers `404`
for it, exactly as for a device that doesn't exist. It is still polled and stays fully manageable in
the admin panel, where its card is marked with a crossed-out eye.

### Device ID

Devices are identified by an 8-character hex ID derived from their MAC address (first 8 characters of SHA-256). This remains stable even when the device's IP address changes.

Example: MAC `AA:BB:CC:DD:EE:FF` → ID `a1b2c3d4`

## Dashboard

![Dashboard with two six-outlet strips and four plugs](docs/dashboard.png)

Search matches device and outlet names across groups. Clear the search to return to
the selected group. Use the sun or moon button to change the browser's saved theme.
The bell keeps the last 20 notifications until page reload. Up to two toasts appear
at once. A dash indicates unavailable power data. Offline devices have a Reconnect action.

## Tests

Run from the repository root with the development dependencies installed.

```sh
uv run pytest -q
node --test tests/dashboard.test.mjs
```

Browser tests use Node.js 22.12+ and Playwright with mocked HTTP and SSE.
No running server, device credentials or physical plugs are needed. The following
optional setup installs test tools outside the checkout.

```sh
tools_dir=$(mktemp -d)
npm install --prefix "$tools_dir" playwright
export NODE_PATH="$tools_dir/node_modules"
"$tools_dir/node_modules/.bin/playwright" install chromium
node --test tests/browser/*.test.cjs
```

Alternatively, set `CHROMIUM_PATH` to an installed Chromium executable instead
of running the browser install command.

## Admin workspace

![Admin editing a six-outlet strip](docs/admin.png)

Sign in at `/admin`, then use **Scan network** to discover devices on the server's
local interfaces. Select a device to edit its name, group and outlet settings.
**Show on dashboard** applies immediately. Use **Save changes** for the other fields.
Clear a token field to remove that restriction. Connection settings are under
**Connection and advanced settings**. Both pages share the browser theme.
