// Local mock of the Xero Accounting API v2.0 and the Xero identity token endpoint. Test use only. All values are made up.
import http from "node:http";

export const INV_ID = "11111111-1111-4111-8111-111111111111";
export const CONTACT_ID = "22222222-2222-4222-8222-222222222222";

export async function startMock() {
  const calls = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const query = Object.fromEntries(url.searchParams.entries());
    calls.push({
      method: req.method ?? "", path: url.pathname, query,
      auth: req.headers.authorization, tenant: req.headers["xero-tenant-id"], accept: req.headers.accept,
    });
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };

    if (url.pathname === "/connect/token") {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const form = Object.fromEntries(new URLSearchParams(raw).entries());
        const basicOk = req.headers.authorization === "Basic " + Buffer.from("cid:csecret").toString("base64");
        if (basicOk && form.grant_type === "refresh_token" && form.refresh_token === "good-refresh") {
          return send(200, { access_token: "fresh-token", refresh_token: "rotated-refresh", expires_in: 1800 });
        }
        return send(400, { error: "invalid_grant" });
      });
      return;
    }

    const auth = req.headers.authorization ?? "";
    const valid = auth === "Bearer valid-token" || auth === "Bearer fresh-token";
    if (!valid) return send(401, { Title: "Unauthorized", Status: 401, Detail: "AuthorizationUnsuccessful" });
    if (req.headers["xero-tenant-id"] !== "tenant-test-1") return send(403, { Title: "Forbidden", Status: 403, Detail: "AuthenticationUnsuccessful" });

    switch (url.pathname) {
      case "/api.xro/2.0/Invoices":
        return send(200, {
          Invoices: [
            {
              InvoiceID: INV_ID, InvoiceNumber: "INV-0001", Type: "ACCREC", Status: query.Statuses ?? "AUTHORISED",
              Date: "/Date(1767225600000+0000)/", DateString: "2026-01-01T00:00:00",
              DueDate: "/Date(1769817600000+0000)/", DueDateString: "2026-01-31T00:00:00",
              CurrencyCode: "AUD", Total: 110, AmountDue: 110,
              Contact: { ContactID: CONTACT_ID, Name: "Example Customer", Addresses: [{ AddressLine1: "hidden" }] },
            },
          ],
          pagination: { page: 1, pageSize: 100, pageCount: 1, itemCount: 1 },
        });
      case `/api.xro/2.0/Invoices/${INV_ID}`:
        return send(200, {
          Invoices: [{
            InvoiceID: INV_ID, InvoiceNumber: "INV-0001", Type: "ACCREC", Status: "AUTHORISED", Total: 110,
            Contact: { ContactID: CONTACT_ID, Name: "Example Customer" },
            LineItems: [{ LineItemID: "li-1", Description: "Consulting", Quantity: 1, UnitAmount: 100, LineAmount: 100, Tracking: [] }],
          }],
        });
      case "/api.xro/2.0/Contacts":
        return send(200, { Contacts: [{ ContactID: CONTACT_ID, Name: "Example Customer", ContactStatus: "ACTIVE", IsCustomer: true, EmailAddress: "customer@example.com" }] });
      case `/api.xro/2.0/Contacts/${CONTACT_ID}`:
        return send(200, {
          Contacts: [{
            ContactID: CONTACT_ID, Name: "Example Customer",
            Addresses: [{ AddressType: "STREET", City: "Sydney", Country: "Australia" }],
            Phones: [{ PhoneType: "DEFAULT", PhoneNumber: "0000 0000" }],
            ContactPersons: [{ FirstName: "Pat", LastName: "Example", EmailAddress: "pat@example.com" }],
          }],
        });
      case "/api.xro/2.0/Accounts":
        return send(200, { Accounts: [{ AccountID: "acc-1", Code: "200", Name: "Sales", Type: "REVENUE", Class: "REVENUE", Status: "ACTIVE" }] });
      default:
        return send(404, { Title: "Not Found", Status: 404 });
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  return {
    apiBase: `http://127.0.0.1:${port}/api.xro/2.0`,
    identityBase: `http://127.0.0.1:${port}`,
    calls,
    close: () => new Promise((r) => server.close(() => r())),
  };
}
