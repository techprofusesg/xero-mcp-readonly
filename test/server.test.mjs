import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startMock, INV_ID, CONTACT_ID } from "./mock-xero.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverJs = path.join(here, "..", "dist", "index.js");

let mock;
before(async () => { mock = await startMock(); });
after(async () => { await mock.close(); });

const baseEnv = () => ({ XERO_TENANT_ID: "tenant-test-1", XERO_ACCESS_TOKEN: "valid-token", XERO_API_BASE: mock.apiBase, XERO_IDENTITY_BASE: mock.identityBase });

async function connect(env) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [serverJs], env: { ...env }, stderr: "pipe" });
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(transport);
  return client;
}

const text = (result) => result.content[0].text;
const isApiCall = (c) => c.path.startsWith("/api.xro/");

test("lists the five read-only tools, all marked readOnlyHint", async () => {
  const client = await connect(baseEnv());
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["get_contact", "get_invoice", "list_accounts", "list_contacts", "list_invoices"]);
  for (const t of tools) assert.equal(t.annotations?.readOnlyHint, true, t.name);
  await client.close();
});

test("list_invoices passes filters and tenant header and returns trimmed fields", async () => {
  const client = await connect(baseEnv());
  const res = await client.callTool({ name: "list_invoices", arguments: { statuses: ["AUTHORISED"], type: "ACCREC", contact_id: CONTACT_ID, page: 2 } });
  const data = JSON.parse(text(res));
  assert.equal(data.invoices[0].InvoiceNumber, "INV-0001");
  assert.equal(data.invoices[0].Date, "2026-01-01T00:00:00");
  assert.equal(data.invoices[0].Contact.Addresses, undefined);
  const call = mock.calls.find((c) => c.path === "/api.xro/2.0/Invoices" && c.query.page === "2");
  assert.ok(call, "expected a GET /Invoices call");
  assert.equal(call.method, "GET");
  assert.equal(call.tenant, "tenant-test-1");
  assert.equal(call.accept, "application/json");
  assert.equal(call.query.Statuses, "AUTHORISED");
  assert.equal(call.query.where, 'Type=="ACCREC"');
  assert.equal(call.query.ContactIDs, CONTACT_ID);
  await client.close();
});

test("get_invoice, list_contacts, get_contact and list_accounts work", async () => {
  const client = await connect(baseEnv());
  const inv = JSON.parse(text(await client.callTool({ name: "get_invoice", arguments: { invoice_id: INV_ID } })));
  assert.equal(inv.LineItems[0].Description, "Consulting");
  assert.equal(inv.LineItems[0].Tracking, undefined);

  const contacts = JSON.parse(text(await client.callTool({ name: "list_contacts", arguments: { search_term: "Example" } })));
  assert.equal(contacts.contacts[0].ContactID, CONTACT_ID);
  assert.ok(mock.calls.some((c) => c.path === "/api.xro/2.0/Contacts" && c.query.searchTerm === "Example"));

  const contact = JSON.parse(text(await client.callTool({ name: "get_contact", arguments: { contact_id: CONTACT_ID } })));
  assert.equal(contact.ContactPersons[0].FirstName, "Pat");
  assert.equal(contact.Addresses[0].City, "Sydney");

  const accounts = JSON.parse(text(await client.callTool({ name: "list_accounts", arguments: { type: "REVENUE", status: "ACTIVE" } })));
  assert.equal(accounts.accounts[0].Name, "Sales");
  const accCall = mock.calls.find((c) => c.path === "/api.xro/2.0/Accounts");
  assert.equal(accCall.query.where, 'Type=="REVENUE" AND Status=="ACTIVE"');

  for (const c of mock.calls) if (isApiCall(c)) assert.equal(c.method, "GET", c.path);
  await client.close();
});

test("invalid invoice id is rejected before any request", async () => {
  const client = await connect(baseEnv());
  const before = mock.calls.length;
  const res = await client.callTool({ name: "get_invoice", arguments: { invoice_id: "../Contacts" } });
  assert.equal(res.isError, true);
  assert.equal(mock.calls.length, before);
  await client.close();
});

test("expired token without refresh returns a clear error", async () => {
  const client = await connect({ ...baseEnv(), XERO_ACCESS_TOKEN: "expired" });
  const res = await client.callTool({ name: "list_accounts", arguments: {} });
  assert.equal(res.isError, true);
  assert.match(text(res), /expired/);
  await client.close();
});

test("refresh-token mode gets a new access token automatically", async () => {
  const client = await connect({
    XERO_TENANT_ID: "tenant-test-1", XERO_REFRESH_TOKEN: "good-refresh", XERO_CLIENT_ID: "cid", XERO_CLIENT_SECRET: "csecret",
    XERO_API_BASE: mock.apiBase, XERO_IDENTITY_BASE: mock.identityBase,
  });
  const res = await client.callTool({ name: "list_invoices", arguments: {} });
  const data = JSON.parse(text(res));
  assert.equal(data.invoices.length, 1);
  assert.ok(mock.calls.some((c) => c.path === "/connect/token" && c.method === "POST"));
  await client.close();
});
