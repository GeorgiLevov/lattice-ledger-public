# Lattice Ledger

A private notebook for pages, folders, and agents.

Live: https://lattice-ledger.flint-plane.workers.dev

## What it is

Lattice Ledger is a single-user web notebook. You write in a block editor that feels close to Notion. Agents can read and write your pages over a REST API or MCP.

It runs on Cloudflare Workers, D1, and R2. There is one account. You sign in with a password.

## Writing

- Block editor with slash menu (bold, italic, lists, quotes, code, callouts, tables, columns, toggles, dividers)
- Folders and page links
- Local undo/redo and recent page history
- Autosave
- Prefix search

Callouts, toggles, and columns survive Markdown round-trips. An agent that reads a page as Markdown and writes it back keeps the rich blocks.

## Agents

Generate an API key in Settings. Use it with the REST API or as an MCP server.

- REST: `https://lattice-ledger.flint-plane.workers.dev/api`
- MCP: same origin, requires the API key

Uploads go to R2 (8 MB limit). Existing files stored in D1 remain readable.

## Status

Single-user. The source is private. This repo is the public-facing page.
