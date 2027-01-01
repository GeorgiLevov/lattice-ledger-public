<picture>
  <source media="(prefers-color-scheme: dark)" srcset="logo-dark.svg">
  <img src="logo-light.svg" width="64" height="64" alt="">
</picture>

# Lattice Ledger

A private writing notebook with a block editor, folders, page links and whole-notebook backups.

[Open Lattice Ledger](https://lattice-ledger.flint-plane.workers.dev/) · [Read the latest release](https://github.com/GeorgiLevov/lattice-ledger-public/releases/latest) · [Browse all releases](https://github.com/GeorgiLevov/lattice-ledger-public/releases)

## Release notes

This repository contains release notes and branding. The application is developed privately. GitHub’s automatic ZIP and tar.gz downloads contain documentation only.

The archives for earlier releases were recreated here from their notes. Each entry includes the original release date. The date GitHub displays may reflect when the notes moved here.

## Install on Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/GeorgiLevov/lattice-ledger-public/tree/master/install/cloudflare)

The installer is in [`install/cloudflare/`](install/cloudflare/). It creates a Worker, D1 database, KV namespace, and R2 bucket in the installing account. Read `LICENSE`, `NOTICE`, `THIRD_PARTY.md`, and `SOURCE.md` in that folder before you install.

You need a Cloudflare account. If the account has no R2 subscription, Cloudflare asks you to enable R2 before the bucket can be created. Generate a claim secret, paste it into `SETUP_CLAIM_SECRET` on the deploy form, then open the `workers.dev` URL, enter the same secret, and create a password. Save a page and reopen it to confirm the notebook is yours.

The installer README covers Wrangler install, upgrade, restore, and rollback.

## Installation plans

1. **Cloudflare** is the supported packaged installation.
2. **Docker Compose** will follow for people running a private instance on Linux or a VPS.
3. **Self-install options** will come later, including packages for local builds and one-click installation where supported.
