# Deployment

Target: one always-on Linux VM (2 vCPU / 4 GB, Ubuntu 24.04) in an India region, Docker
Engine with the Compose plugin, and a domain whose A record points at the VM. Caddy obtains
and renews the TLS certificate automatically, and HTTPS and WSS share one host.

## 1. Provision the VM

```sh
# as root on a fresh Ubuntu 24.04 VM
adduser --disabled-password --gecos '' deploy
usermod -aG sudo deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh   # add your public key to authorized_keys
curl -fsSL https://get.docker.com | sh
usermod -aG docker deploy
ufw default deny incoming && ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw enable
install -d -o deploy -g deploy /opt/krikbuzz /opt/krikbuzz/infra
```

Note that Docker-published ports bypass ufw. Only Caddy publishes ports (80 and 443); PostgreSQL, Redis and the API are reachable only on the internal `edge` network.

DNS: create an `A` record for the domain pointing at the VM's public IP before the first
start, so Caddy can complete the ACME challenge.

## 2. Configure

```sh
# as deploy, on the VM
cd /opt/krikbuzz
# copy infra/env.production.example from the repository to .env, then fill it in:
#   openssl rand -base64 48   → JWT_SECRET
#   openssl rand -hex 24      → POSTGRES_PASSWORD (also inside DATABASE_URL), METRICS_TOKEN
chmod 600 .env
```

The filled `.env` never enters git. `TRUST_PROXY=172.28.0.0/24` matches the compose
network, so client IPs come from Caddy's `X-Forwarded-For` and nobody else's.

## 3. Deploy

Images are built and pushed by `ci.yml` on every push to `main`:
`ghcr.io/<owner>/krikbuzz-api:<git-sha>`. If the package is private, run `docker login ghcr.io`
on the VM once with a token that has `read:packages`.

Manual (on the VM, with `infra/` copied from the repository):

```sh
sh infra/deploy.sh ghcr.io/<owner>/krikbuzz-api:<sha>
printf '%s' "$ADMIN_PASSWORD" | docker compose -f infra/docker-compose.yml --env-file .env \
  run --rm -T api node dist/scripts/create-admin.js --email ops@example.com --password-stdin
```

Automated: run the `deploy` workflow (Actions → deploy → Run workflow). It needs repository
secrets `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS` and the variable
`BASE_URL`. It uploads `infra/`, runs `deploy.sh`, runs the remote contract tests, and calls
`deploy.sh --rollback` if anything fails. `deploy.sh` records the previous image in
`/opt/krikbuzz/.previous_image`.

### Wicket alerts

They need one pair of keys. This adds a pair to `.env` without showing it. Do it once only: new keys end all existing alerts.

```sh
cd /opt/krikbuzz
grep -q '^VAPID_PUBLIC_KEY=' .env || docker compose -f infra/docker-compose.yml --env-file .env \
  run --rm -T --no-deps api node dist/scripts/vapid-keys.js >> .env
```

### Sign in with Google

Optional. Without it, the button is hidden and email sign-up works as before.

1. In [Google Cloud](https://console.cloud.google.com/auth/clients), create a project and fill in the consent screen: app name, your email, audience **External**. Then press **Publish app**, or only listed test users can sign in.
2. Create a client of type **Web application**. Under **Authorized JavaScript origins**, add `https://<domain>`. No redirect address is needed.
3. Put the client id in `.env` as `GOOGLE_CLIENT_ID=….apps.googleusercontent.com` and run `deploy.sh` again. The id is public. The client secret is not used: do not put it anywhere.

### Two API servers

Set these three in `.env` and run `deploy.sh` again. To go back to one, remove the first and restore the others (`api:3000` and `1`).

```sh
COMPOSE_PROFILES=two
UPSTREAMS="api:3000 api-2:3000"
API_INSTANCES=2
```

## 4. Verify

```sh
BASE_URL=https://<domain> pnpm test:contract     # add CONTRACT_ADMIN_EMAIL/PASSWORD for simulate
pnpm loadtest:fanout --base https://<domain> --clients 50 --balls 100 --report reports/loadtest/p6-live-fanout.json
pnpm loadtest:chaos  --base https://<domain> --clients 50 --balls 100 --report reports/loadtest/p6-live-chaos.json
```

Run the load test from a machine outside the VM. The server's per-IP cap
(`WS_MAX_CONN_PER_IP`, 300 in the production template) must be at least the client
count.

## 5. Operate

- **Uptime:** point an external monitor (for example UptimeRobot or Better Stack, free tier)
  at `https://<domain>/api/ready`, checking for the keyword `"db":"ok"` every minute. A
  `degraded` status still returns 200 and should alert separately on the keyword `"ready"`.
- **Watchdog:** `infra/watchdog.sh` runs from cron every minute and restarts a server whose match has stopped. The line for `crontab -e` is at the top of the file.
- **Logs:** JSON on stdout, rotated by Docker (`json-file`, 10 MB × 5 per container, set in
  compose). `docker compose -f infra/docker-compose.yml logs -f api`.
- **Metrics:** `curl -H "Authorization: Bearer $METRICS_TOKEN" https://<domain>/api/metrics`.
- **Rollback:** `sh infra/deploy.sh --rollback` (or redeploy any earlier SHA). Versions before `5ce654d` do not know the second server: go back to one first.
- **Restart behaviour:** on SIGTERM the simulator releases its advisory lock, WebSocket clients
  get close code 1012 and reconnect with their last seq, then HTTP drains (grace 20 s).
