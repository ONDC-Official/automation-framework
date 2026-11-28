/**
 * The engine reproduces every money figure in the spec's worked examples — all 134 that the
 * protocol repository's reference computation checks (fd/upstream/figures.json) — from the
 * inputs the examples state, to the paisa. The engine was written from the spec's text; the
 * reference computation is an independent implementation of the same text.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { Basis, WithdrawalFigures } from "../src/index.ts";
import { accrue, addTenure, effectiveYield, formatDate, interestPaidBy, parseDate, Ratio, remainder, withdrawalFigures } from "../src/index.ts";
import type { WithdrawalTerms } from "../src/index.ts";

const reference = JSON.parse(readFileSync(new URL("../../../upstream/figures.json", import.meta.url), "utf8")) as { example: string; pointer: string; value: string }[];

const pct = Ratio.percent;
const amt = Ratio.decimal;
const money = (r: Ratio) => r.toFixed(2);

// A band under which the withdrawal is priced at the run-period card rate less `reduction` %.
const band = (reduction: string): WithdrawalTerms => ({
  allowed: true,
  bands: [{ holdingFrom: { duration: 0, unit: "DAY" }, rateApplicable: "CARD_RATE_FOR_RUN_PERIOD_LESS_PENALTY", penaltyBasis: "RATE_REDUCTION", penaltyValue: Ratio.decimal(reduction) }],
});

function figures(): Map<string, string> {
  const out = new Map<string, string>();
  const add = (example: string, pointer: string, value: string) => {
    const key = `${example}${pointer}`;
    assert.ok(!out.has(key), `figure ${key} computed twice`);
    out.set(key, value);
  };
  const addWithdrawal = (example: string, base: string, w: WithdrawalFigures, statement = false) => {
    add(example, `${base}/principal/amount`, money(w.principal));
    add(example, `${base}/principalRemaining/amount`, money(w.principalRemaining));
    add(example, `${base}/rateApplied/value`, w.rateApplied.mul(Ratio.of(100)).toFixed(2));
    add(example, `${base}/interestAlreadyPaid/amount`, money(w.interestAlreadyPaid));
    add(example, `${base}/${statement ? "finalInterestPaid" : "interestPayable"}/amount`, money(w.interestPayable));
    add(example, `${base}/excessInterestRecovered/amount`, money(w.excessInterestRecovered));
    add(example, `${base}/penaltyApplied/amount`, money(w.penaltyApplied));
    add(example, `${base}/charges/amount`, money(w.charges));
    add(example, `${base}/tdsDeducted/amount`, money(w.tdsDeducted));
    add(example, `${base}/${statement ? "netAmountCredited" : "netPayable"}/amount`, money(w.netPayable));
  };

  // Kamala Iyer — QuoteResponse: ₹5,00,000, one year, 8.00 %, cumulative, quarterly, ACT_365,
  // HALF_UP_TO_PAISA, value date 18 September 2026.
  const kamala: Basis = { principal: amt("500000.00"), rate: pct("8.00"), valueDate: parseDate("2026-09-18"), frequency: "QUARTERLY", dayCount: "ACT_365", rounding: "HALF_UP_TO_PAISA", payout: "CUMULATIVE" };
  const maturity = addTenure(kamala.valueDate, 1, "YEAR");
  const toMaturity = accrue(kamala, maturity);
  const firstQuarter = money(toMaturity.lines[0]!.interest);
  const yield8 = effectiveYield(kamala.rate, "QUARTERLY", "CUMULATIVE").toFixed(2);

  add("DiscoveryQueryResponse", "/message/results/0/bucket/effectiveYield/value", effectiveYield(pct("8.60"), "QUARTERLY", "CUMULATIVE").toFixed(2));
  add("DiscoveryQueryResponse", "/message/results/1/bucket/effectiveYield/value", yield8);
  add("QuoteResponse", "/message/quote/effectiveYield/value", yield8);
  add("QuoteResponse", "/message/quote/projectedMaturityDate", formatDate(maturity));
  add("QuoteResponse", "/message/quote/projectedMaturityAmount/amount", money(toMaturity.balance));
  add("QuoteResponse", "/message/quote/taxProjection/projectedTds/amount", "0.00");
  for (const ex of ["OnDepositBooked", "ReadDepositResponse"]) {
    add(ex, "/message/deposit/effectiveYield/value", yield8);
    add(ex, "/message/deposit/maturityDate", formatDate(maturity));
    add(ex, "/message/deposit/maturityAmount/amount", money(toMaturity.balance));
  }
  add("ReadDepositResponse", "/message/deposit/taxProfile/fytdInterestCredited/amount", firstQuarter);
  add("OnLifecycleEventInterestPaid", "/message/event/amounts/gross/amount", firstQuarter);
  add("OnLifecycleEventInterestPaid", "/message/event/amounts/net/amount", firstQuarter);
  add("OnLifecycleEventMaturityDue", "/message/event/amounts/gross/amount", money(toMaturity.balance));

  // Full withdrawal on 15 February 2027 (150 days): card rate assumed 7.00 %, less 0.50 %.
  const full = withdrawalFigures({ basis: kamala, amount: kamala.principal, asOf: parseDate("2027-02-15"), terms: band("0.50"), cardRate: pct("7.00") });
  addWithdrawal("PreviewPrematureFullWithdrawalResponse", "/message/closurePreview", full);
  const closed = "OnServicingRequestPrematureWithdrawalCompleted";
  addWithdrawal(closed, "/message/deposit/closure", full, true);
  add(closed, "/message/deposit/effectiveYield/value", yield8);
  add(closed, "/message/deposit/maturityDate", formatDate(maturity));
  add(closed, "/message/deposit/maturityAmount/amount", money(toMaturity.balance));

  // Partial withdrawal of ₹1,00,000 on 6 April 2027 (200 days): card 7.25 %, less 1.00 %. The
  // remaining ₹4,00,000 continues at 8.00 % from the original value date.
  const asOfPartial = parseDate("2027-04-06");
  const partial = withdrawalFigures({ basis: kamala, amount: amt("100000.00"), asOf: asOfPartial, terms: band("1.00"), cardRate: pct("7.25") });
  const rest = remainder(kamala, partial.principalRemaining, asOfPartial, maturity, "CONTINUES_AT_CONTRACTED_RATE");
  for (const [ex, base, statement] of [
    ["PreviewPartialWithdrawalResponse", "/message/closurePreview", false],
    ["OnLifecycleEventPartiallyWithdrawn", "/message/event/partialWithdrawal", true],
  ] as const) {
    addWithdrawal(ex, base, partial, statement);
    add(ex, `${base}/remainder/maturityAmount/amount`, money(rest.maturityAmount));
  }
  for (const ex of ["OnLifecycleEventPartiallyWithdrawn", "OnServicingRequestPartialWithdrawalCompleted"]) {
    add(ex, "/message/deposit/principal/amount", money(partial.principalRemaining));
    add(ex, "/message/deposit/originalPrincipal/amount", money(kamala.principal));
    add(ex, "/message/deposit/maturityAmount/amount", money(rest.maturityAmount));
    add(ex, "/message/deposit/partialWithdrawals/0/netCredited/amount", money(partial.netPayable));
    add(ex, "/message/deposit/partialWithdrawals/0/principalAfter/amount", money(partial.principalRemaining));
  }
  for (const ex of ["ServicingRequestPartialWithdrawal", "OnServicingRequestPartialWithdrawalCompleted", "ReadServicingRequestInProgress", "OnServicingRequestRejectedRequestInProgress"]) {
    add(ex, "/message/servicingRequest/payload/partialWithdrawal/principalAmount/amount", money(partial.principal));
  }
  add("OnServicingRequestTaxDeclarationAccepted", "/message/taxProfile/fytdInterestCredited/amount", "0.00");

  // Arjun Rao: ₹3,00,000, two years, 7.60 %, interest paid monthly, value date 1 October 2026.
  // ₹1,00,000 withdrawn on 15 May 2027 (226 days): card 6.75 %, less 1.00 %.
  const arjun: Basis = { principal: amt("300000.00"), rate: pct("7.60"), valueDate: parseDate("2026-10-01"), frequency: "QUARTERLY", dayCount: "ACT_365", rounding: "HALF_UP_TO_PAISA", payout: "MONTHLY" };
  const arjunMaturity = addTenure(arjun.valueDate, 2, "YEAR");
  const asOfArjun = parseDate("2027-05-15");
  const monthly = withdrawalFigures({
    basis: arjun,
    amount: amt("100000.00"),
    asOf: asOfArjun,
    terms: band("1.00"),
    cardRate: pct("6.75"),
    interestPaidOnDeposit: interestPaidBy(arjun, asOfArjun, arjunMaturity),
  });
  const nc = "PreviewPartialWithdrawalNonCumulativeResponse";
  addWithdrawal(nc, "/message/closurePreview", monthly);
  const ncRest = remainder(arjun, monthly.principalRemaining, asOfArjun, arjunMaturity, "CONTINUES_AT_CONTRACTED_RATE");
  ncRest.payoutSchedule.forEach((line, i) => {
    add(nc, `/message/closurePreview/remainder/payoutSchedule/${i}/dueDate`, formatDate(line.end));
    add(nc, `/message/closurePreview/remainder/payoutSchedule/${i}/grossInterest/amount`, money(line.interest));
  });
  add(nc, "/message/closurePreview/remainder/maturityAmount/amount", money(ncRest.maturityAmount));
  add("OnServicingRequestRejectedPreviewExpired", "/message/servicingRequest/payload/partialWithdrawal/principalAmount/amount", money(monthly.principal));

  // Nisha Kapoor: ₹2,50,000, two years, 8.40 %, cumulative, quarterly, value date 5 October 2026,
  // remainder REBOOKED. ₹1,00,000 withdrawn on 14 June 2027 (252 days): card 7.50 %, less 1.00 %;
  // the remaining ₹1,50,000 rebooked at 8.10 % to the original maturity.
  const nisha: Basis = { principal: amt("250000.00"), rate: pct("8.40"), valueDate: parseDate("2026-10-05"), frequency: "QUARTERLY", dayCount: "ACT_365", rounding: "HALF_UP_TO_PAISA", payout: "CUMULATIVE" };
  const asOfNisha = parseDate("2027-06-14");
  const rebookedPartial = withdrawalFigures({ basis: nisha, amount: amt("100000.00"), asOf: asOfNisha, terms: band("1.00"), cardRate: pct("7.50") });
  const nishaMaturity = addTenure(nisha.valueDate, 2, "YEAR");
  const rebooked = remainder(nisha, rebookedPartial.principalRemaining, asOfNisha, nishaMaturity, "REBOOKED", pct("8.10"));
  const rb = "PreviewPartialWithdrawalRebookedResponse";
  addWithdrawal(rb, "/message/closurePreview", rebookedPartial);
  add(rb, "/message/closurePreview/remainder/maturityDate", formatDate(rebooked.maturityDate));
  add(rb, "/message/closurePreview/remainder/maturityAmount/amount", money(rebooked.maturityAmount));
  return out;
}

describe("the engine reproduces the reference computation's 134 figures", () => {
  const ours = figures();
  it("computes exactly the same set of figures", () => {
    assert.equal(reference.length, 134);
    assert.deepEqual([...ours.keys()].sort(), reference.map((f) => `${f.example}${f.pointer}`).sort());
  });
  for (const f of reference) {
    it(`${f.example}${f.pointer} = ${f.value}`, () => assert.equal(ours.get(`${f.example}${f.pointer}`), f.value));
  }
  it("does not produce the closed form: ₹5,41,216.04, not ₹5,41,216.08 (Compounding worked example)", () => {
    assert.equal(ours.get("QuoteResponse/message/quote/projectedMaturityAmount/amount"), "541216.04");
  });
});
