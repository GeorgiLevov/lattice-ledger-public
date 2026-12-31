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

## Installation pilot

A limited Cloudflare installer is in [`install/cloudflare/`](install/cloudflare/). It creates a Worker, D1 database, KV namespace, and R2 bucket in the installing account. Read the license files in that folder before you install.

Pilot link:

https://deploy.workers.cloudflare.com/?url=https://github.com/GeorgiLevov/lattice-ledger-public/tree/master/install/cloudflare

This is not yet the supported install path. The public README does not show a Deploy button.

## Installation plans

1. **Cloudflare** is in a limited pilot, with guided setup for a new account.
2. **Docker Compose** will follow for people running a private instance on Linux or a VPS.
3. **Self-install options** will come later, including packages for local builds and one-click installation where supported.
