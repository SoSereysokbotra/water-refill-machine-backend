# water-refill-machine-backend

Backend and documentation for the IoT Water Refill Machine: QR payment (ABA PayWay KHQR), cashless water dispensing with flow + weight verification.

| Folder | Contents |
|---|---|
| [apps/api/](apps/api/) | NestJS backend for ABA PayWay, machine connectivity, and fleet operations |
| [firmware/esp32-gateway/](firmware/esp32-gateway/) | ESP32 WROOM-32 gateway firmware (PlatformIO). See [firmware/esp32-gateway/README.md](firmware/esp32-gateway/README.md) |
| [docs/](docs/) | Project documentation (hardware, firmware, backend, testing, operations) |

**Hardware team using FC41D** — see the [HTTPS integration guide](docs/04-Cloud-and-Payment/fc41d-device-https.md) for the device API and bench test.

**Existing ESP32 machines** — see the [STM32–ESP32 UART guide](docs/04-Cloud-and-Payment/stm32-qr-payment-integration.md).

## Run the backend locally

```powershell
pnpm install
if (-not (Test-Path apps/api/.env)) {
  Copy-Item apps/api/.env.example apps/api/.env
}
docker compose -f infra/docker-compose.yml up -d --wait
pnpm --filter @wrm/api db:deploy
pnpm --filter @wrm/api db:seed
pnpm --filter @wrm/api exec tsx --env-file=.env src/main.ts
```

The example environment uses mock PayWay. Open `http://localhost:3000/dev` to exercise the local payment flow.
