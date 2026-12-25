# Inkwell

Inkwell is a private notebook for pages, folders, and agents.

**Live site:** https://inkwell.flint-plane.workers.dev

## Sign in

Open the live site and sign in with the workspace password. Inkwell uses a single password for the whole notebook.

## Write

Create a page from the sidebar and start typing. Type `/` to open the slash menu and insert a heading, list, table, image, callout, or another block.

Search with `Ctrl/Cmd + K`. Search matches word prefixes, so `Welc` finds `Welcome`.

## Connect an agent

1. Sign in and open **Settings**.
2. Create an API key. The key is shown once, so copy it then.
3. Paste the MCP config into your client, or send the key on REST requests.

MCP config:

```json
{
  "mcpServers": {
    "inkwell": {
      "url": "https://inkwell.flint-plane.workers.dev/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_API_KEY"
      }
    }
  }
}
```

REST example:

```bash
curl -H "Authorization: Bearer YOUR_API_KEY" "https://inkwell.flint-plane.workers.dev/api/search?q=Welc"
```

## About this repository

This is the public mirror and demo page for Inkwell. The full source is private.
