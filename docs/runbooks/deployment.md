# Runbook: Deploy, verify and roll back

Production runs on a VPS as Docker containers: **one** API container (`ma-server`)
plus the two frontends (`ma-client`, `ep-client`), behind an HTTPS reverse proxy.
Each image is built from its own repository with `npm ci` and that repo's
`package-lock.json` — the same dependency tree CI tests.

> The API must stay a **single instance**: Socket.IO keeps rooms in memory (no
> adapter). Before running a second API container, add a shared Socket.IO
> adapter and sticky sessions. Scheduled jobs are already safe across
> instances (MongoDB job lock in `src/utils/jobLock.ts`).

## 1. Before you deploy

- CI is green on the commit you are deploying (all three repos have
  `.github/workflows/ci.yml`: typecheck, lint, tests, dependency audit, build,
  Docker image build; the MA client also runs the Playwright smoke suite).
- **Back up the database** (see §5) if the release includes a migration script.
- Note the image tags currently running — that is your rollback target:
  `docker ps --format '{{.Names}}  {{.Image}}'`

## 2. Build images (tag = git commit)

```bash
# API
cd misun-academy-server
docker build -t ma-server:$(git rev-parse --short HEAD) .

# Main site — NEXT_PUBLIC_* are baked in at build time
cd ../misun-academy-client
docker build -t ma-client:$(git rev-parse --short HEAD) \
  --build-arg NEXT_PUBLIC_BASE_API_URL=https://<api-host>/api/v1 \
  --build-arg NEXT_PUBLIC_SITE_URL=https://<site-host> \
  --build-arg NEXT_PUBLIC_APP_URL=https://<site-host> \
  --build-arg NEXT_PUBLIC_AUTH_URL=https://<site-host> \
  --build-arg NEXT_PUBLIC_MA_FRONTEND_URL=https://<site-host> \
  --build-arg NEXT_PUBLIC_EP_FRONTEND_URL=https://<esun-host> \
  --build-arg NEXT_PUBLIC_FACEBOOK_PIXEL_ID=<pixel-id> \
  --build-arg NEXT_PUBLIC_GA_ID=<ga-id> .

# Esun Point — same build args, with its own SITE_URL
cd ../Esun-Point-Client
docker build -t ep-client:$(git rev-parse --short HEAD) --build-arg … .
```

A blank or missing optional `NEXT_PUBLIC_*` arg is treated as "not set".
`NEXT_PUBLIC_BASE_API_URL` is required — the build fails without it.

## 3. Runtime configuration (env files on the server, never in git or images)

| Container | Runtime env (names only) |
|---|---|
| `ma-server` | everything in `misun-academy-server/.env.example`, incl. `NODE_ENV=production`, `MONGO_URI`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `AUTH_COOKIE_DOMAIN`, `SSL_*`, `EMAIL_*`, `CLOUDINARY_*`, `CRON_SECRET`, `SENTRY_DSN` |
| `ma-client` / `ep-client` | `META_PIXEL_ID`, `META_CAPI_TOKEN` (server-only); `NEXT_PUBLIC_*` are already in the image |

Keep each env file `chmod 600`, owned by the deploy user.

## 4. Deploy

```bash
TAG=<new-tag>
# Optional migration, using the NEW image against production data:
docker run --rm --env-file /srv/ma/server.env ma-server:$TAG node dist/scripts/<migration>.js

docker rm -f ma-server && docker run -d --name ma-server --restart unless-stopped \
  --env-file /srv/ma/server.env -p 127.0.0.1:5000:5000 ma-server:$TAG
docker rm -f ma-client && docker run -d --name ma-client --restart unless-stopped \
  --env-file /srv/ma/client.env -p 127.0.0.1:3000:3000 ma-client:$TAG
docker rm -f ep-client && docker run -d --name ep-client --restart unless-stopped \
  --env-file /srv/ma/ep.env -p 127.0.0.1:3001:3001 ep-client:$TAG
```

Bind ports to `127.0.0.1` so only the reverse proxy (TLS termination) can reach them.
`docker stop` sends SIGTERM; the API stops schedulers and the email worker,
drains HTTP and closes MongoDB within 30 s (`src/server.ts`).

## 5. Verify (each step must pass)

```bash
docker inspect --format '{{.State.Health.Status}}' ma-server ma-client ep-client   # "healthy"
curl -fsS https://<api-host>/ready          # {"success":true,"status":"ready"}
curl -fsS https://<site-host>/api/health    # {"status":"ok"}
curl -fsS https://<esun-host>/api/health
curl -sI https://<site-host>/dashboard | grep -i location   # -> /auth/login?redirect_url=…
docker logs --since 10m ma-server | grep '"level":50'      # no new errors
docker logs --since 10m ma-client | grep next.request_error
```

Then do one manual pass: sign in, open a course in the classroom, start a
checkout (cancel at the gateway).

## 6. Roll back

Re-run step 4 with the **previous tag** noted in §1. Images are immutable, so a
rollback is a container swap (~seconds). If the release ran a migration, check
the migration's notes: additive migrations (new indexes/fields) need no undo;
anything destructive must be restored from the §7 backup.

## 7. Backups

- **Before every migration** and at least daily:
  `mongodump --uri "$MONGO_URI" --gzip --archive=/srv/backups/ma-$(date +%F-%H%M).gz`
  (If the database is on MongoDB Atlas, enable Atlas continuous backups instead
  and treat this as an extra pre-migration snapshot.)
- Keep 14 daily + 4 weekly archives, copied off the VPS.
- **Test a restore quarterly** into a scratch database:
  `mongorestore --uri "<scratch-uri>" --gzip --archive=<file> --drop`

## 8. What to watch after a deploy

Structured log events worth alerting on:

| Event | Meaning |
|---|---|
| `"level":50` (API) | any server error |
| `next.request_error` (frontends) | Server Component / route handler error |
| `webhook_signature_failure` | SSLCommerz IPN rejected — if frequent, IPNs are being lost |
| `webhook_signature_legacy_match` | IPN matched the old signature scheme; once this never appears, delete the fallback in `payment.service.ts` |
| `digital_product.payment_mismatch` / `payment.data_mismatch` | gateway amount / tran_id did not match an order |
| `Scheduled job already running on another instance` | expected during overlapping deploys only |

## 9. Load testing (staging only)

`load/k6-public.js` exercises the public endpoints every storefront visit
calls (settings, courses, current batch, bootcamp, announcements, digital
products) with ~200 virtual users, failing on p95 > 500 ms or > 1 % errors.

1. Point a staging API at a **copy** of production data, with
   `NODE_ENV=stage` and `RATE_LIMIT_DISABLED=true` (the flag is ignored when
   `NODE_ENV=production`).
2. `k6 run -e BASE_URL=https://<staging-api> load/k6-public.js`
3. Record the result (`load/summary.json`) with the VPS size and MongoDB tier.
   Only claim the capacity you measured on that hardware.

