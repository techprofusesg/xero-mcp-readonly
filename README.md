# Xero MCP Server (read-only)

A small, read-only [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server for the [Xero Accounting API](https://developer.xero.com/documentation/api/accounting/overview). It lets Claude Desktop, Claude Code and other MCP clients answer questions about your Xero invoices, bills, contacts and chart of accounts, without being able to change anything.

Built and maintained by [TechProfuse](https://tp.io/partners/claude/), which helps teams connect Claude to the business systems they already use.

## What it does

| Tool | What it returns | Xero API call |
|---|---|---|
| `list_invoices` | Invoices and bills, optionally filtered by status, type (sales invoices or bills), contact or invoice number | `GET /Invoices` |
| `get_invoice` | One invoice or bill with its line items | `GET /Invoices/{InvoiceID}` |
| `list_contacts` | Customers and suppliers, optionally searched by name | `GET /Contacts` |
| `get_contact` | One contact with its addresses, phones and contact persons | `GET /Contacts/{ContactID}` |
| `list_accounts` | The chart of accounts, optionally filtered by type, class or status | `GET /Accounts` |

Example questions:

- "Which sales invoices in Xero are still authorised but unpaid?"
- "Show me invoice INV-0001 and its line items."
- "List our revenue accounts in Xero."

## Read-only by design

- Every Xero Accounting API request is an HTTP `GET`. The server has no tool that creates, edits, approves, emails or deletes anything.
- All five tools are marked with the MCP `readOnlyHint` annotation.
- For extra safety, authorise the Xero app with **read-only scopes** (see below). Xero will then refuse any write even if a token were misused.
- Credentials are read only from environment variables. Nothing is stored or logged by the server, and tokens are never written to output.
- Responses are trimmed to the useful fields.

## Requirements

- Node.js 20 or newer
- A Xero organisation and a Xero app created in the [Xero Developer portal](https://developer.xero.com/app/manage)

## Installation

```bash
git clone https://github.com/techprofusesg/xero-mcp-readonly.git
cd xero-mcp-readonly
npm install
npm run build
```

## Getting credentials

1. In the [Xero Developer portal](https://developer.xero.com/app/manage), create an app. A **Custom Connection** (client credentials, for your own organisation) or a standard OAuth 2.0 web app both work.
2. Request only these read-only scopes:
   `accounting.invoices.read accounting.contacts.read accounting.settings.read`
   Add `offline_access` if you want a refresh token. (Apps that still use the older broad scopes can use `accounting.transactions.read` instead of `accounting.invoices.read`.)
3. Get an access token as described in the [Xero OAuth 2.0 documentation](https://developer.xero.com/documentation/guides/oauth2/overview). Xero access tokens last 30 minutes, so the refresh-token setup below is recommended for daily use.
4. Find the tenant ID (the Xero organisation ID for the API) by calling `GET https://api.xero.com/connections` with your access token, as described in Xero's documentation.

## Configuration

| Variable | Required | Description |
|---|---|---|
| `XERO_TENANT_ID` | Yes | Xero tenant ID of the organisation to read. |
| `XERO_ACCESS_TOKEN` | Yes, unless refresh settings are given | A Xero OAuth 2.0 access token. |
| `XERO_REFRESH_TOKEN` | Optional | Refresh token. Used with `XERO_CLIENT_ID` and `XERO_CLIENT_SECRET` to get new access tokens automatically. |
| `XERO_CLIENT_ID` | With refresh token | Xero app client ID. |
| `XERO_CLIENT_SECRET` | With refresh token | Xero app client secret. |

Xero rotates refresh tokens each time they are used. The server keeps the newest refresh token in memory while it runs, but it cannot save it to disk. If you restart the server after a refresh, you may need to supply the latest refresh token again, or get a new one.

## Claude Desktop setup

Add this to `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`; Windows: `%APPDATA%\Claude\claude_desktop_config.json`), then restart Claude Desktop.

```json
{
  "mcpServers": {
    "xero": {
      "command": "node",
      "args": ["/absolute/path/to/xero-mcp-readonly/dist/index.js"],
      "env": {
        "XERO_TENANT_ID": "your-tenant-id",
        "XERO_REFRESH_TOKEN": "your-refresh-token",
        "XERO_CLIENT_ID": "your-client-id",
        "XERO_CLIENT_SECRET": "your-client-secret"
      }
    }
  }
}
```

For a quick test you can use `"XERO_ACCESS_TOKEN": "your-access-token"` instead of the three refresh-token values.

The same file is saved as [`claude_desktop_config.example.json`](claude_desktop_config.example.json).

## Claude Code setup

```bash
claude mcp add xero \
  -e XERO_TENANT_ID=your-tenant-id \
  -e XERO_REFRESH_TOKEN=your-refresh-token \
  -e XERO_CLIENT_ID=your-client-id \
  -e XERO_CLIENT_SECRET=your-client-secret \
  -- node /absolute/path/to/xero-mcp-readonly/dist/index.js
```

## Development and tests

```bash
npm run build   # compile TypeScript
npm test        # build, then run the test suite against a local mock of the Xero API
```

The tests start the server over stdio with the MCP client SDK and check that only the five read tools are offered, that every Xero Accounting API call is a `GET`, that bad IDs are rejected, and that token refresh works. They use made-up data and never contact Xero.

## Data and privacy

Invoice and contact data can include personal data. Before connecting an MCP server to accounting data, check your organisation's data rules and the terms of the AI service you use. Giving the server a read-only token and limiting who can run it are simple first steps.

## About

Built and maintained by TechProfuse. For help connecting Claude to Xero, Zoho Books, Google Workspace, Microsoft 365 and other business systems, see [Claude implementation by TechProfuse](https://tp.io/partners/claude/). Tech Profuse Pvt Ltd (India) is an Anthropic Claude Select Partner.

This project is not affiliated with or endorsed by Xero Limited or Anthropic. Xero is a trademark of Xero Limited. Claude is a trademark of Anthropic.

## Licence

[MIT](LICENSE)
