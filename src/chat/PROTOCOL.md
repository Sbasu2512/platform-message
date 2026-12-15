# PhoneBridge chat protocol (v1)

Messages are end-to-end encrypted by the apps (see the apps' shared/e2ee.ts). The server stores and forwards opaque
envelopes and never sees plaintext. It does see who sends to whom and when (metadata); sealed-sender is future work.

Identity: users are accounts (userId/username); every user has devices (phone, linked desktops). A device is named by its
Ed25519 public key, `deviceId` = Device.signPub (base64). Envelopes are addressed to DEVICES. A sender seals one envelope per
recipient device (and may include its own other devices).

All times on the wire are ISO 8601 UTC strings (`2026-12-14T08:12:00.000Z`); the database stores epoch milliseconds (BigInt).

## WebSocket  `GET {base}/v1/stream`  (ws/wss; JSON text frames, `{ "t": <type>, ... }`)

Auth is a challenge, so devices need no accurate clock:
1. S→C `{t:"challenge", nonce}`  (32 random bytes, base64, single use, valid 60 s)
2. C→S `{t:"auth", deviceId, sig}`  sig = Ed25519 over the UTF-8 text `pb/ws/v1|<nonce>` with the device key
3. S→C `{t:"ready", userId, queued}` (queued = envelopes waiting) or `{t:"error", code}` then close(4401)
   Unknown, revoked or badly signed device → INVALID_SIGNATURE / DEVICE_NOT_FOUND. No other frame is accepted before `ready`.
   After `ready` the server pushes queued envelopes oldest first, then live ones.

Frames after `ready`:
- C→S `{t:"send", id, to:[{deviceId, envelope}], media?:[mediaId]}`
  `id` = client-generated UUID of the message (idempotency key: re-sending the same id from the same device never duplicates).
  Limits: ≤50 targets, envelope ≤ 65536 chars, ≤10 media, all-or-nothing.
- S→C `{t:"accepted", id}` once ALL envelopes are stored (the sender shows "sent").
- S→C `{t:"rejected", id, code, deviceIds?}`  codes: UNKNOWN_DEVICE (listed in deviceIds; revoked/unknown), QUEUE_FULL
  (a recipient device already has MAX_QUEUED_PER_DEVICE waiting), TOO_LARGE, TOO_MANY_TARGETS, MEDIA_NOT_FOUND, RATE_LIMITED.
- S→C `{t:"message", eid, id, from, createdAt, envelope, media}`  eid = server envelope id, from = sender deviceId.
- C→S `{t:"ack", eid}`  (stored durably on the device first). The server deletes that envelope (and the media no longer
  referenced by any waiting envelope), then S→C to the sender's connected devices `{t:"delivered", id, deviceId}`
  (best-effort, not stored). Unacked envelopes are re-sent after reconnect; clients dedupe by `id` + `from`.
- `{t:"ping"}` ↔ `{t:"pong"}` (also WebSocket-level pings every 25 s; idle sockets are closed after 70 s without any frame/pong).
- Calls (feature flag CALLS_ENABLED, default false; otherwise `{t:"error", code:"CALLS_DISABLED"}`):
  C→S `{t:"signal", to:deviceId, payload}` (payload ≤16 KB, sealed by the apps) → S→C `{t:"signal", from, payload}`;
  never stored; offline/unknown target → S→C `{t:"signal-failed", to}`.
- Rate limit: 30 frames / 10 s per connection (token bucket) → `{t:"error", code:"RATE_LIMITED"}`.
- Malformed frame → `{t:"error", code:"BAD_FRAME"}` (connection stays open).
- Presence: User.isActive is true while at least one of the user's devices is connected (setOnline on first connect / last disconnect).

Store-and-forward: an envelope waits until the recipient device acks it or it expires (MESSAGE_TTL_DAYS, default 30; epoch
check on the server clock; the message's own time is never used). A cleanup job runs every 10 minutes.

## HTTP (signed requests)

Headers: `X-PB-Device` (deviceId), `X-PB-Time` (ISO UTC, accepted ±5 min of server time), `X-PB-Nonce` (random, unique per
request, remembered 10 min), `X-PB-Signature` = Ed25519 over
`pb/http/v1|<METHOD>|<path without query>|<X-PB-Time>|<X-PB-Nonce>|<bodySha256Hex>`
where bodySha256Hex is the `X-PB-Content-Sha256` header (hex) if present, else sha256 of the empty string.
Failure → 401/403 with the usual envelope (INVALID_SIGNATURE, etc.). The device must be active (not revoked).

- `POST /v1/media`  body = ciphertext bytes (`Content-Type: application/octet-stream`), header `X-PB-Content-Sha256`.
  The server streams it to storage while hashing; the hash must match, size ≤ MEDIA_MAX_BYTES (default 100 MiB) else 413.
  → 201 `{success:true,data:{mediaId, size, expiresAt}}`. The file is encrypted by the sender (random key travels inside the
  E2EE message); the server stores only ciphertext. An upload not referenced by any `send` within 1 hour is deleted.
- `GET /v1/media/:mediaId` → ciphertext bytes. Allowed for the uploader, or a device that currently has a waiting envelope
  referencing it. 404 otherwise.
- Deleted automatically when its last referencing envelope is acked/expired, or by the 1-hour orphan rule.
- `GET /v1/calls/ice` → `{iceServers:[{urls, username?, credential?}], expiresAt}` (CALLS_ENABLED only, else 404). STUN_URLS;
  TURN_URLS + TURN_SECRET give time-limited coturn credentials (username `<expiryEpochSeconds>:<userId>`, credential
  base64(HMAC-SHA1(TURN_SECRET, username)), valid TURN_CREDENTIAL_TTL_SECONDS, default 3600).

Media storage is a directory (MEDIA_DIR, default ./data/media). On Hugging Face Spaces it points at the mounted bucket path.

## Environment variables (all in .env.example)
MESSAGE_TTL_DAYS=30, MAX_QUEUED_PER_DEVICE=1000, MEDIA_DIR=./data/media, MEDIA_MAX_BYTES=104857600,
CALLS_ENABLED=false, STUN_URLS=, TURN_URLS=, TURN_SECRET=, TURN_CREDENTIAL_TTL_SECONDS=3600
