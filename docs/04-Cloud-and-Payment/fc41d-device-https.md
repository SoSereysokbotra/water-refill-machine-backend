# FC41D device HTTPS integration

The hardware team can use this contract to connect the FC41D to the same Water Refill Machine backend used by the dashboard. The host firmware owns the payment UI, dispense logic, and local queue. The FC41D handles Wi-Fi and HTTPS using its AT interface.

## Set up one test machine

1. Provision a dedicated test machine with all three volume prices using the existing dashboard or machine API. For local development, the database seed provides `WRM-900`.
2. Generate a separate random key using `node -p "require('node:crypto').randomBytes(32).toString('base64url')"`. Add it privately to the backend environment. For example, set `DEVICE_API_KEYS='{"WRM-900":"<generated-key>"}'` in the git-ignored backend environment file. Every server process serving or processing this environment needs the same mapping.
3. Restart the backend processes. Use a dedicated machine ID for the HTTPS bench test. Before switching an existing machine, finish its open transactions, drain its outcome queue, and disconnect the old gateway. MQTT traffic for enrolled IDs is suppressed by the backend. Retire any old broker credentials as part of hardware cutover.
4. Use `https://<backend-host>` for the FC41D. The existing Caddy deployment forwards `/v1/*` to the backend. Check server certificate verification on the module.

All device requests use `X-Machine-Id: WRM-900` and `Authorization: Bearer <generated-key>`. Supply `Content-Type: application/json` with POST requests. Unknown credentials return `401`. Keep device keys out of source control and firmware logs.

To rotate a key, replace its value in the backend environment, restart the backend processes, and update the device. To decommission an HTTP machine, disable it in the fleet and remove its key from the backend environment.

## Request flow

| Request | Example JSON request body | What the firmware does |
|---|---|---|
| `POST /v1/device/payments` | `{"v":1,"request_id":"0123456789abcdef","volume_ml":500}` | Save the request ID for retries. A pending response includes `tran_id`, `qr_string`, `amount`, `currency`, `volume_ml`, and `expires_at`. Use a fresh request ID for each new selection. |
| `GET /v1/device/payments/{tran_id}` | | Poll while that QR is active. `pending` means wait. Only `paid` for the active transaction permits dispensing, once. Other states, including `expired`, `dispensed` and `dispense_unknown`, give no dispense authorization. |
| `POST /v1/device/payments/{tran_id}/outcome` | `{"v":1,"tran_id":"<same ID>","result":"ok","flow_ml":500,"weight_g":500}` | Store the result durably before sending it. A response with `status: "ok"` confirms receipt, including on replay. A response with `status: "rejected"` confirms the backend recorded a permanent rejection. Keep the outcome on connection loss, `429`, or server error and retry with backoff. |
| `POST /v1/device/heartbeat` | `{"v":1,"fw":"bench-example","uptime_s":10,"rssi":-55,"heap":12000,"stm32":{"link":"ok","state":"IDLE"},"pending_outcomes":0,"rejected_outcomes":0,"dropped_outcomes":0}` | Report actual telemetry and queued outcomes. The response has `{ v, config }`. Use the returned prices, currency, and enabled flag. Existing presence monitoring detects missed heartbeats. |

For payment creation, a replay can return a status without QR fields. On `429` or an ambiguous network failure, retry with the same request ID. Polling returns lowercase payment states and is scoped to the authenticated machine. The QR response's `expires_at` is UTC. Carry the transaction ID through the local dispense process so repeated polls, resets, or retries cannot trigger a second dispense.

This contract covers payment creation, payment polling, dispense outcomes, and heartbeats. MQTT cancellation, standalone faults, and config acknowledgements do not yet have standalone HTTPS routes.

## Test before connecting hardware

From the repository root, with the local PostgreSQL, Redis, and Mosquitto services running and the API pointed at those services:

```powershell
pnpm --filter @wrm/api exec vitest run test/device-http.e2e.spec.ts
```

The test acts as a laptop client over a real loopback HTTP connection. It uses mock PayWay, checks machine credentials and payment isolation, and resends a dispense outcome to verify idempotency.

On the FC41D bench, verify an authenticated heartbeat over HTTPS first. Then run the payment flow using the ABA sandbox, check that the QR displays and that one paid transaction dispenses once, and disconnect Wi-Fi before submitting the outcome. Reconnect and verify the saved result is acknowledged. See Quectel's FC41D AT Commands Manual §2.6 for `AT+QHTTPCFG`, `AT+QHTTPGET`, `AT+QHTTPPOST`, and `AT+QHTTPREAD`.
