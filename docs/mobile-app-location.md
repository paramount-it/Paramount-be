# Mobile app: sign-in, punch and location tracking

The ERP uses exactly these endpoints, so the app and the ERP show the same data.
Base URL: `https://<api-host>/api/v1`. Every response is `{ "data": ... }`; errors are
`{ "error": { "code", "message", "details?" } }`. Interactive reference (non-production): `/docs`.

## 1. Sign-in (no cookies)

Send `X-Client: mobile` on every auth call. The refresh token then comes back in the JSON body
instead of a cookie; keep it in secure storage (Keychain / EncryptedSharedPreferences).

| Call | Body | Result |
|---|---|---|
| `POST /auth/login` | `{ email, password }` | `{ accessToken, refreshToken, expiresIn, user }` or `{ otp: { challenge, ... } }` |
| `POST /auth/otp/verify` | `{ challenge, code }` (6 digits from email) | same as login |
| `POST /auth/refresh` | `{ refreshToken }` | new `{ accessToken, refreshToken }` — **always store the new refresh token**; reusing an old one signs the user out everywhere |
| `POST /auth/logout` | `{ refreshToken }` + `Authorization` | 204 |

All other calls: `Authorization: Bearer <accessToken>`. On `401`, refresh once and retry.

## 1a. Delete account (app only)

Send `Authorization` and `X-Client: mobile`. The ERP website cannot call these endpoints.

| Call | Body | Result |
|---|---|---|
| `GET /erp/me/account/deletion` | — | `{ pending, graceDays, requestedAt, deleteAt }` |
| `POST /erp/me/account/deletion` | `{ password }` | schedules deletion 7 days later |
| `POST /erp/me/account/deletion/cancel` | — | cancels a pending deletion |

During the 7 days the employee can still sign in and cancel. After `deleteAt`, login returns `403 ACCOUNT_DELETED` and the employee record is marked inactive. Attendance, payroll and statutory records are kept for company obligations.

## 2. Punch in / out (every employee, tracking on or off)

Get a fresh GPS fix (high accuracy, ~15 s timeout) before calling. If there is no fix, send
`locationError` instead of `location`: `denied` | `unavailable` | `timeout` | `unsupported`.

```http
GET  /erp/me/punch/today
POST /erp/me/punch/in   { "mode": "Office" | "Site" | "Field Visit", "location": { "lat": 28.61, "lng": 77.36, "accuracy": 12 } }
POST /erp/me/punch/out  { "location": { "lat": 28.62, "lng": 77.37, "accuracy": 9 } }
POST /erp/me/punch/out  { "locationError": "denied" }
```

The server looks up the street address in the background; it appears on the attendance record and in
the day view.

**Fake GPS:** on Android, send `"mocked": true` inside `location` when `Location.isMock()` /
`isFromMockProvider()` is true. Such punches are flagged for HR.

**Location check (employees HR set to "Only at a set location" — a pin + radius picked on the map in
Edit Employee):** the punch response includes

```json
"inCheck": { "status": "Out of range", "site": "Sector 62, Noida, Uttar Pradesh 201309", "distanceM": 420, "radiusM": 150 },
"review": "Pending"
```

`status` is `In range` | `Out of range` | `No location` | `Mock location` | `Not configured`; `site` is the
address of the employee's punch-in location. The punch is always saved; when `review` is `Pending`, show
"You are 420 m from your punch-in location. Sent to HR for approval." `review` later becomes `Approved` or `Rejected` (rejected = day marked Absent). Punch-out returns
`outCheck` the same way. Employees with the "Anywhere" rule get no `inCheck`.

## 3. Background tracking (only when HR has tracking on)

```http
GET /erp/me/location/config
→ { "tracking": true, "punchedIn": true, "shouldTrack": true, "intervalSec": 300, "maxBatch": 50, "maxAgeHours": 24 }
```

- Call it on app start, on resume, and right after punch in / punch out.
- Run the background location service **only while `shouldTrack` is true**; stop it after punch out.
- Every `intervalSec` (5 min) record `{ lat, lng, accuracy, at (ISO time of the fix), speed (m/s), battery (0–100), source: "app" }`.
- Queue fixes on the device and upload in batches (max 50 per call). Offline is fine: fixes up to 24 h old are accepted.

```http
POST /erp/me/location { "pings": [ { "lat": 28.61, "lng": 77.36, "accuracy": 14, "at": "2026-11-01T05:35:00Z", "battery": 76, "source": "app" } ] }
→ { "accepted": 1, "rejected": 0 }
```

`409` = HR switched tracking off: stop the service and clear the queue.
Android: foreground service with a visible notification + `ACCESS_BACKGROUND_LOCATION`.
iOS: "Always" permission + background location mode.

## 4. Showing the day (employee's own screen)

```http
GET /erp/me/location/dates?from=2026-11-01&to=2026-11-30   → [{ "date", "pings", "punched" }]
GET /erp/me/location/day?date=2026-11-01
```

Day response (same shape HR gets from `GET /erp/employees/{id}/location/day`):

```json
{
  "date": "2026-11-01", "tracking": true, "intervalSec": 300, "addresses": true,
  "punch": { "in": "09:12", "out": "18:40", "inAt": "...", "outAt": "...", "mode": "Field Visit",
             "inLoc": { "lat": 0, "lng": 0, "accuracy": 0 }, "inAddress": "Sector 62, Noida, ...",
             "outLoc": { ... }, "outAddress": "...", "inLocError": null, "outLocError": null },
  "pings":  [{ "lat", "lng", "accuracy", "at", "battery", "source" }],
  "path":   [{ "lat", "lng" }],
  "snapped": true,
  "stops":  [{ "lat", "lng", "from", "to", "minutes", "pings", "address" }],
  "summary": { "pings": 98, "firstAt": "...", "lastAt": "...", "distanceKm": 42.7, "stops": 5, "stoppedMins": 210 }
}
```

Draw `path` as the route polyline (it follows roads when `snapped` is true), an IN pin at
`punch.inLoc`, an OUT pin at `punch.outLoc`, and numbered pins for `stops` (stays of 10+ minutes).
Times are UTC ISO strings; show them in IST. Use the app's own Google Maps SDK key
(Android/iOS-restricted); the server key is never sent to clients.
