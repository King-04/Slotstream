import { describe, expect, it } from "vitest";
import { formatAmount, parseAmount } from "./amounts";
import { checkAddress, samePaymentKey } from "./address";
import { checkLink } from "./links";
import { DEMO_IDENTITIES } from "../services/mock/demoIdentities";

describe("amount parsing (no floats)", () => {
  it("parses exact decimals", () => {
    expect(parseAmount("0.1", 6)).toEqual({ ok: true, value: 100_000n });
    expect(parseAmount("1,234.567891", 6)).toEqual({ ok: true, value: 1_234_567_891n });
    expect(parseAmount("5", 0)).toEqual({ ok: true, value: 5n });
  });
  it("rejects bad input", () => {
    for (const bad of ["", "abc", "1.2345678", "-1", "1e6", "0", "0.000000", "1.5"]) {
      expect(parseAmount(bad, bad === "1.5" ? 0 : 6).ok, bad).toBe(false);
    }
    expect(parseAmount("99999999999999999999", 6).ok).toBe(false);
  });
  it("formats round-trip", () => {
    expect(formatAmount(1_234_567_891n, 6)).toBe("1,234.567891");
    expect(formatAmount(5_000_000n, 6)).toBe("5");
    expect(formatAmount(1_500_000n, 6, { maxFraction: 2 })).toBe("1.5");
  });
});

describe("address checks", () => {
  const test = DEMO_IDENTITIES[0]!.address;
  it("accepts a testnet key address on preprod", () => {
    expect(checkAddress(test, "preprod").ok).toBe(true);
  });
  it("rejects wrong network, script addresses and garbage", () => {
    expect(checkAddress(test, "mainnet").ok).toBe(false);
    expect(checkAddress("addr_test1wpnlxv2xv9a9ucvnvzqakwepzl9ltx7jzgm53av2e9ncv4sysemm8", "preprod").ok).toBe(false);
    expect(checkAddress("addr_test1" + "q".repeat(60), "preprod").ok).toBe(false);
    expect(checkAddress("<script>", "preprod").ok).toBe(false);
  });
  it("compares payment keys", () => {
    expect(samePaymentKey(test, test)).toBe(true);
    expect(samePaymentKey(test, DEMO_IDENTITIES[1]!.address)).toBe(false);
  });
});

describe("submitted links", () => {
  it("accepts public https links", () => {
    expect(checkLink("https://www.tiktok.com/@a/video/1").ok).toBe(true);
  });
  it("refuses dangerous or private links", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,<b>", "http://youtube.com/x", "https://user:pw@x.com/", "https://127.0.0.1/a", "https://localhost/a", "https://[::1]/", "x".repeat(3000)]) {
      expect(checkLink(bad).ok, bad).toBe(false);
    }
  });
});
