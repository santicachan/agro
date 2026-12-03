import { describe, expect, it } from "vitest";
import { parseIssuerInvoiceNumber } from "./issuer-number";

describe("parseIssuerInvoiceNumber", () => {
  it("splits the usual formats", () => {
    expect(parseIssuerInvoiceNumber("0003-00001234")).toEqual({ pointOfSale: 3, number: 1234 });
    expect(parseIssuerInvoiceNumber("A 00012-00000077")).toEqual({ pointOfSale: 12, number: 77 });
    expect(parseIssuerInvoiceNumber("3/1234")).toEqual({ pointOfSale: 3, number: 1234 });
    expect(parseIssuerInvoiceNumber("0000300001234")).toEqual({ pointOfSale: 3, number: 1234 });
  });
  it("returns null when it can't tell PV from number", () => {
    expect(parseIssuerInvoiceNumber("1234")).toBeNull();
    expect(parseIssuerInvoiceNumber("")).toBeNull();
  });
});
