#!/usr/bin/env node
/**
 * xero-mcp-readonly
 * A read-only Model Context Protocol (MCP) server for Xero.
 * Built and maintained by TechProfuse: https://tp.io/partners/claude/
 *
 * Exposes only read tools (GET requests to the Xero Accounting API v2.0):
 *   list_invoices, get_invoice, list_contacts, get_contact, list_accounts
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadConfig, XeroClient, XeroApiError, type QueryValue } from "./xero.js";

const VERSION = "0.1.0";

let client: XeroClient;
try {
  client = new XeroClient(loadConfig());
} catch (err) {
  // Never print secrets; only the configuration message.
  console.error(`[xero-mcp-readonly] ${(err as Error).message}`);
  process.exit(1);
}

const server = new McpServer({ name: "xero-mcp-readonly", version: VERSION });

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function fail(err: unknown): ToolResult {
  const msg = err instanceof XeroApiError || err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text", text: `Error: ${msg}` }], isError: true };
}

function pick<T extends Record<string, unknown>>(obj: T, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

function asArray(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? (v as Record<string, unknown>[]) : [];
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** Xero returns dates as "DateString" (ISO) and "/Date(ms+0000)/". Prefer the readable form. */
function withReadableDates(o: Record<string, unknown>): Record<string, unknown> {
  const out = { ...o };
  if (typeof out.DateString === "string") out.Date = out.DateString;
  if (typeof out.DueDateString === "string") out.DueDate = out.DueDateString;
  delete out.DateString;
  delete out.DueDateString;
  return out;
}

const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const guid = (label: string) => z.string().regex(GUID, `${label} must be a GUID.`).describe(label);

const pageField = {
  page: z.number().int().min(1).optional().describe("Page number, starting at 1 (100 records per page)."),
};

const INVOICE_STATUSES = ["DRAFT", "SUBMITTED", "AUTHORISED", "PAID", "VOIDED", "DELETED"] as const;

// ---------- Invoices ----------

const INVOICE_LIST_FIELDS = [
  "InvoiceID", "InvoiceNumber", "Type", "Status", "Date", "DateString", "DueDate", "DueDateString",
  "CurrencyCode", "SubTotal", "TotalTax", "Total", "AmountDue", "AmountPaid", "Reference", "SentToContact",
];

function summariseInvoice(inv: Record<string, unknown>): Record<string, unknown> {
  const out = withReadableDates(pick(inv, INVOICE_LIST_FIELDS));
  const c = obj(inv.Contact);
  if (c.ContactID !== undefined || c.Name !== undefined) out.Contact = pick(c, ["ContactID", "Name"]);
  return out;
}

server.registerTool(
  "list_invoices",
  {
    title: "List invoices",
    description:
      "List invoices and bills in the Xero organisation (read-only). Filter by status, type (sales invoices or bills), contact or invoice number.",
    inputSchema: {
      statuses: z.array(z.enum(INVOICE_STATUSES)).min(1).max(6).optional().describe("Filter by one or more invoice statuses, for example [\"AUTHORISED\"]."),
      type: z.enum(["ACCREC", "ACCPAY"]).optional().describe("ACCREC = sales invoices, ACCPAY = bills (purchases)."),
      contact_id: guid("Xero contact ID").optional(),
      invoice_numbers: z.array(z.string().regex(/^[A-Za-z0-9 ._\/-]{1,50}$/, "Invalid invoice number.")).min(1).max(20).optional()
        .describe("Filter by specific invoice numbers."),
      order: z.enum(["Date ASC", "Date DESC", "DueDate ASC", "DueDate DESC", "UpdatedDateUTC DESC"]).optional()
        .describe("Sort order."),
      ...pageField,
    },
    annotations: READ_ONLY,
  },
  async ({ statuses, type, contact_id, invoice_numbers, order, page }): Promise<ToolResult> => {
    try {
      const query: Record<string, QueryValue> = {
        Statuses: statuses?.join(","),
        ContactIDs: contact_id,
        InvoiceNumbers: invoice_numbers?.join(","),
        order,
        page,
        where: type ? `Type=="${type}"` : undefined,
      };
      const body = await client.get("/Invoices", query);
      return ok({
        invoices: asArray(body.Invoices).map(summariseInvoice),
        pagination: body.pagination,
      });
    } catch (err) {
      return fail(err);
    }
  },
);

const INVOICE_FIELDS = [
  ...INVOICE_LIST_FIELDS, "LineAmountTypes", "TotalDiscount", "AmountCredited", "AmountPaid",
  "FullyPaidOnDate", "UpdatedDateUTC", "Url", "HasAttachments",
];

server.registerTool(
  "get_invoice",
  {
    title: "Get invoice",
    description: "Get one invoice or bill with its line items from Xero by invoice ID (read-only).",
    inputSchema: { invoice_id: guid("Xero invoice ID") },
    annotations: READ_ONLY,
  },
  async ({ invoice_id }): Promise<ToolResult> => {
    try {
      const body = await client.get(`/Invoices/${invoice_id}`);
      const inv = withReadableDates(asArray(body.Invoices)[0] ?? {});
      const out = pick(inv, INVOICE_FIELDS.filter((f) => f !== "DateString" && f !== "DueDateString"));
      const c = obj(inv.Contact);
      if (c.ContactID !== undefined || c.Name !== undefined) out.Contact = pick(c, ["ContactID", "Name", "EmailAddress"]);
      out.LineItems = asArray(inv.LineItems).map((li) =>
        pick(li, ["LineItemID", "ItemCode", "Description", "Quantity", "UnitAmount", "DiscountRate", "AccountCode", "TaxType", "TaxAmount", "LineAmount"]),
      );
      return ok(out);
    } catch (err) {
      return fail(err);
    }
  },
);

// ---------- Contacts ----------

const CONTACT_LIST_FIELDS = [
  "ContactID", "ContactNumber", "AccountNumber", "ContactStatus", "Name", "FirstName", "LastName",
  "EmailAddress", "IsSupplier", "IsCustomer", "DefaultCurrency", "UpdatedDateUTC",
];

server.registerTool(
  "list_contacts",
  {
    title: "List contacts",
    description: "List contacts (customers and suppliers) in Xero (read-only). Optionally search by name.",
    inputSchema: {
      search_term: z.string().max(100).optional().describe("Case-insensitive search on contact name, first name, last name, contact number or email."),
      include_archived: z.boolean().optional().describe("Include archived contacts (default false)."),
      order: z.enum(["Name ASC", "Name DESC", "UpdatedDateUTC DESC"]).optional(),
      ...pageField,
    },
    annotations: READ_ONLY,
  },
  async ({ search_term, include_archived, order, page }): Promise<ToolResult> => {
    try {
      const body = await client.get("/Contacts", {
        searchTerm: search_term,
        includeArchived: include_archived,
        order,
        page,
      });
      return ok({
        contacts: asArray(body.Contacts).map((c) => pick(c, CONTACT_LIST_FIELDS)),
        pagination: body.pagination,
      });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "get_contact",
  {
    title: "Get contact",
    description: "Get one contact (customer or supplier) from Xero by contact ID (read-only).",
    inputSchema: { contact_id: guid("Xero contact ID") },
    annotations: READ_ONLY,
  },
  async ({ contact_id }): Promise<ToolResult> => {
    try {
      const body = await client.get(`/Contacts/${contact_id}`);
      const c = asArray(body.Contacts)[0] ?? {};
      const out = pick(c, [
        ...CONTACT_LIST_FIELDS, "TaxNumber", "CompanyNumber", "Website", "Balances",
      ]);
      out.Addresses = asArray(c.Addresses).map((a) =>
        pick(a, ["AddressType", "AddressLine1", "AddressLine2", "City", "Region", "PostalCode", "Country"]),
      );
      out.Phones = asArray(c.Phones).map((p) =>
        pick(p, ["PhoneType", "PhoneCountryCode", "PhoneAreaCode", "PhoneNumber"]),
      );
      out.ContactPersons = asArray(c.ContactPersons).map((p) =>
        pick(p, ["FirstName", "LastName", "EmailAddress", "IncludeInEmails"]),
      );
      return ok(out);
    } catch (err) {
      return fail(err);
    }
  },
);

// ---------- Accounts ----------

const ACCOUNT_TYPES = [
  "BANK", "CURRENT", "CURRLIAB", "DEPRECIATN", "DIRECTCOSTS", "EQUITY", "EXPENSE", "FIXED",
  "INVENTORY", "LIABILITY", "NONCURRENT", "OTHERINCOME", "OVERHEADS", "PREPAYMENT", "REVENUE",
  "SALES", "TERMLIAB", "PAYGLIABILITY", "SUPERANNUATIONEXPENSE", "SUPERANNUATIONLIABILITY", "WAGESEXPENSE",
] as const;

server.registerTool(
  "list_accounts",
  {
    title: "List accounts",
    description: "List the chart of accounts in Xero (read-only). Optionally filter by account type, class or status.",
    inputSchema: {
      type: z.enum(ACCOUNT_TYPES).optional().describe("Filter by account type, for example REVENUE or EXPENSE."),
      account_class: z.enum(["ASSET", "EQUITY", "EXPENSE", "LIABILITY", "REVENUE"]).optional().describe("Filter by account class."),
      status: z.enum(["ACTIVE", "ARCHIVED"]).optional().describe("Filter by account status."),
      order: z.enum(["Code ASC", "Name ASC", "Type ASC"]).optional(),
    },
    annotations: READ_ONLY,
  },
  async ({ type, account_class, status, order }): Promise<ToolResult> => {
    try {
      const clauses: string[] = [];
      if (type) clauses.push(`Type=="${type}"`);
      if (account_class) clauses.push(`Class=="${account_class}"`);
      if (status) clauses.push(`Status=="${status}"`);
      const body = await client.get("/Accounts", { where: clauses.length ? clauses.join(" AND ") : undefined, order });
      return ok({
        accounts: asArray(body.Accounts).map((a) =>
          pick(a, [
            "AccountID", "Code", "Name", "Type", "Class", "Status", "Description", "TaxType",
            "EnablePaymentsToAccount", "ShowInExpenseClaims", "BankAccountNumber", "CurrencyCode", "ReportingCode",
          ]),
        ),
      });
    } catch (err) {
      return fail(err);
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`[xero-mcp-readonly] v${VERSION} ready (read-only).`);
