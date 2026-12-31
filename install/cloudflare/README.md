# Lattice Ledger

Lattice Ledger is a private, single-user writing workspace. This tree is a standalone Cloudflare template. It creates its own Worker, D1 database, KV namespace, and R2 bucket. It does not attach to any existing deployment.

## Deploy to Cloudflare

Pilot install link:

https://deploy.workers.cloudflare.com/?url=https://github.com/GeorgiLevov/lattice-ledger-public/tree/master/install/cloudflare

This is a limited pilot. Provider-side provisioning from a fresh account is still being checked.

Read `LICENSE`, `NOTICE`, `THIRD_PARTY.md`, and `SOURCE.md` before you install. Lattice Ledger is proprietary software with free redistribution.

## What you need

- A Cloudflare account
- Node.js 22 or later
- Wrangler, installed with the project
- R2 enabled on the account if you want the 8 MB upload limit. R2 requires a subscription checkout. The free allowance still applies after that. If R2 is missing, remove the `FILES` binding and the Worker stores uploads in D1 with a 1.5 MB limit.

## Costs

Workers, D1, KV, and R2 have free allowances on Cloudflare. This template does not add paid products. Enable R2 only if you accept that subscription checkout. Watch the Cloudflare dashboard if you expect traffic or storage above the free allowance.

## Install with Wrangler

1. Clone this template.
2. Install dependencies.

```bash
npm ci
```

3. Sign in to Cloudflare.

```bash
npx wrangler login
```

4. Create a claim secret. Keep it out of git, shell history files you share, URLs, and logs.

```bash
openssl rand -hex 32
```

5. Build and deploy. The first deploy provisions D1, KV, and R2 from `wrangler.jsonc`. The Worker creates the schema on the first request. Resource IDs are written by Cloudflare into your local config. Do not copy IDs from another account.

```bash
npm run deploy
```

6. Store the claim secret on the Worker.

```bash
npx wrangler secret put SETUP_CLAIM_SECRET
```

Paste the value from step 4. Setup stays closed until this secret exists.

7. Open the `workers.dev` URL printed by Wrangler. Enter the claim secret and create a password with at least 8 characters. The claim expires 24 hours after the Worker first sees the secret. A used claim stays closed after the owner password exists.

8. Check health.

```bash
curl https://YOUR_WORKER_HOST/api/health
```

The JSON body should include `"ok": true` and a storage backend. Settings shows the app version.

## MCP and OAuth

This template sets `MCP_RESOURCE` to `auto`. The Worker derives `https://YOUR_WORKER_HOST/mcp` from the request origin on HTTPS. OAuth stays closed until the owner claim pins that origin. Later requests on a different host are refused. After deploy, open `https://YOUR_WORKER_HOST/.well-known/oauth-protected-resource/mcp` and confirm the `resource` field matches that host.

Point MCP clients at `https://YOUR_WORKER_HOST/mcp`. Use an API key from Settings, or ChatGPT OAuth as described in the app.

Local `wrangler dev` keeps working on localhost.

## Upgrade

1. Export a backup before you change the Worker.

```bash
npx wrangler d1 export lattice-ledger-install-db --remote --output backup.sql
```

If the `FILES` binding is present, copy the R2 objects as well. Keep the backup files off the Worker.

2. Unpack or pull the new template revision into a clean directory. Keep your local `wrangler.jsonc` resource IDs.
3. Run `npm ci` and `npm run deploy`.
4. Confirm `/api/health` and sign in.

Keep `SETUP_MODE` set to `claim`. Keep the `SETUP_CLAIM_SECRET` secret in place. After the owner password exists, the claim is unused.

## Restore

1. Create a replacement Worker, D1 database, KV namespace, and R2 bucket, or reuse the existing ones after a failed upgrade.
2. Import the D1 backup.

```bash
npx wrangler d1 execute lattice-ledger-install-db --remote --file backup.sql
```

3. Restore R2 objects if you copied them.
4. Deploy the same template revision that produced the backup.
5. Sign in with the owner password. Do not run first-visit setup on a database that already has a user.

## Rollback

Roll the Worker back to the previous Cloudflare deployment. Leave D1, KV, and R2 in place unless you intend to discard notebook data.

```bash
npx wrangler rollback
```

If the rolled-back Worker cannot read the current schema, restore the D1 backup from before the upgrade, then roll the Worker back.

## Uninstall

1. Delete the Worker.
2. Delete the D1 database named `lattice-ledger-install-db` if you no longer need the notebook.
3. Delete the KV namespace bound as `OAUTH_KV`.
4. Delete the R2 bucket named `lattice-ledger-install-files`.

## Owner recovery

If the claim succeeded and the password was never stored, open the Worker URL again. Setup stays open until a password exists. Enter the same claim secret and create the password.

If you still have the owner password, sign in. The claim is unused after that.

If you lost the owner password, restore a D1 backup from a time when you still knew the password, or replace the `users` row only if you accept that this is a destructive reset.

## Expired claim recovery

If setup closed because the unused claim expired, store a new claim secret.

```bash
openssl rand -hex 32
npx wrangler secret put SETUP_CLAIM_SECRET
```

The Worker starts a new 24 hour window when it first sees the new secret. Then open the Worker URL and finish setup.

## Local development

```bash
npm ci
npx wrangler d1 migrations apply DB --local
```

Create `.dev.vars` from `.dev.vars.example` and set `SETUP_CLAIM_SECRET` for local claim checks. Then run `npm run preview`.
