#!/usr/bin/env python3
"""Adds click-to-open examples (<details class="ex">) to the component guide's steps.
   python3 tests/guide-examples.py components/index.html
   Re-runnable: removes the examples it added before (marked data-gen) and adds them again.
   JSON examples carry data-schema; tests/components-page.test.js validates them against the swagger."""
import json, re, sys, html

path = sys.argv[1] if len(sys.argv) > 1 else 'components/index.html'
src = open(path, encoding='utf-8').read()
src = re.sub(r'<details class="ex" data-gen[^>]*>.*?</details>\n?', '', src, flags=re.S)

def J(o):
    """indent 2, but a list of plain values, or a small flat object, stays on one line"""
    s = json.dumps(o, indent=2, ensure_ascii=False)
    s = re.sub(r'\[\s*\n\s*((?:"[^"\n]*"|-?[0-9.]+|true|false|null)(?:,\s*\n\s*(?:"[^"\n]*"|-?[0-9.]+|true|false|null))*)\s*\n\s*\]',
               lambda m: '[' + re.sub(r',\s*\n\s*', ', ', m.group(1)) + ']', s)
    s = re.sub(r'\{\s*\n\s*((?:"[^"\n]*": (?:"[^"\n]*"|-?[0-9.]+|true|false|null))(?:,\s*\n\s*"[^"\n]*": (?:"[^"\n]*"|-?[0-9.]+|true|false|null)){0,3})\s*\n\s*\}',
               lambda m: '{ ' + re.sub(r',\s*\n\s*', ', ', m.group(1)) + ' }' if len(m.group(1)) < 90 else m.group(0), s)
    return s
M = lambda a: {"amount": a, "currency": "INR", "minorUnits": 2}
T = lambda d, u: {"duration": d, "unit": u}
R = lambda v: {"value": v, "basis": "PER_ANNUM"}
TXN, CONF, APP, QT = "6a0b6b2e-64c4-4c8a-9b2a-3f6f1c2d55aa", "c41f0d2e-8b7a-4e19-9f63-0a52d7e1b884", "APP-EXAPP-2026-0917-004412", "QT-MOCK-77120031"
MOCK = "mock-issuer.fd.workbench.example"
COMP = {"frequency": "QUARTERLY", "dayCountConvention": "ACT_365", "roundingRule": "HALF_UP_TO_PAISA"}

# ---------- shared example data, spec shapes ----------
issuer_participant = {
    "subscriberId": "fd.examplebank.in", "role": "DEPOSIT_ISSUER", "legalName": "Example Small Finance Bank Ltd",
    "regulatoryLicence": {"regulator": "RBI", "licenceType": "SFB", "licenceNumber": "MUM-SFB-0042"},
    "actionGroups": ["DISCOVERY", "BOOKING", "SERVICING", "DOCUMENTS", "GRIEVANCE"],
    "capabilities": {
        "supportedProductClasses": ["REGULAR"], "entityClassesAccepted": ["INDIVIDUAL_RESIDENT"],
        "kycMethodsAccepted": ["ISSUER_HOSTED", "CKYC_LOOKUP"], "paymentModesAccepted": ["UPI", "NET_BANKING"],
        "servicingActionsSupported": ["PREMATURE_FULL_WITHDRAWAL", "NOMINEE_UPDATE"], "etbCheckSupported": True,
        "slaCommitments": [{"obligation": "on_eligibility_check after eligibility.check", "window": "PT5M"},
                           {"obligation": "on_deposit_booked after funds are realised", "window": "P1BD"}],
        "fieldConstraints": [{"field": "Address.line1", "maxLength": 40}]},
    "grievanceContact": {"nodalOfficerName": "R. Menon", "email": "grievance@examplebank.in"},
    "declarationVersion": "5", "declarationEffectiveFrom": "2026-09-01T00:00:00+05:30"}
scheme = {
    "schemeId": "SCH-EXBANK-REGULAR-001", "issuerSubscriberId": "fd.examplebank.in", "name": "Regular Fixed Deposit",
    "version": "3", "productClass": "REGULAR", "tenureOptions": [T(12, "MONTH"), T(24, "MONTH")],
    "amountBounds": {"min": M("10000.00"), "max": M("1000000.00"), "multiples": M("1000.00"), "currency": "INR"},
    "payoutFrequencies": ["CUMULATIVE", "QUARTERLY"], "compounding": COMP,
    "maturityOptionsSupported": ["AUTO_RENEW_PRINCIPAL", "CREDIT_TO_LINKED_ACCOUNT"],
    "prematureWithdrawal": {"allowed": True, "minimumHoldingPeriod": T(7, "DAY"), "penaltyBasis": "RATE_REDUCTION",
                            "penaltyValue": R("1.00"), "rateApplicable": "CARD_RATE_FOR_RUN_PERIOD_LESS_PENALTY"},
    "depositInsurance": {"covered": True, "scheme": "DICGC", "coverageLimit": M("500000.00")},
    "capabilities": {
        "entityClassesAccepted": ["INDIVIDUAL_RESIDENT"], "kycMethodsAccepted": ["ISSUER_HOSTED", "CKYC_LOOKUP"],
        "paymentModesAccepted": ["UPI", "NET_BANKING"], "servicingActionsSupported": ["PREMATURE_FULL_WITHDRAWAL", "NOMINEE_UPDATE"],
        "vkycSequencing": "AFTER_FUNDING", "vkycWindow": "P2BD",
        "kycWaiverRule": {"waiverAvailable": True, "maxAmount": M("50000.00"), "maxTenure": T(12, "MONTH"),
                          "conditionsText": "Up to ₹50,000 and 12 months: video KYC waived"},
        "etbCheckSupported": True, "nominationSupported": True, "autoRenewalSupported": True,
        "loanAgainstDepositSupported": False, "sameDayCancellationAfterBooking": {"allowed": False}},
    "effectiveFrom": "2026-09-01T00:00:00+05:30", "signature": "Zk3q…Aw=="}
def bucket(m, pf, rate, yld):
    return {"tenureFrom": T(m, "MONTH"), "tenureTo": T(m, "MONTH"), "amountSlabFrom": M("10000.00"), "amountSlabTo": M("1000000.00"),
            "customerCategory": "GENERAL", "callable": True, "payoutFrequency": pf, "interestRate": R(rate), "effectiveYield": R(yld), "compounding": COMP}
ratecard = {"rateCardId": "RC-EXBANK-REGULAR-001-2026-09", "issuerSubscriberId": "fd.examplebank.in", "schemeId": "SCH-EXBANK-REGULAR-001",
            "effectiveFrom": "2026-09-01T00:00:00+05:30", "publishedAt": "2026-08-28T18:00:00+05:30",
            "buckets": [bucket(12, "CUMULATIVE", "7.25", "7.45"), bucket(12, "QUARTERLY", "7.25", "7.25"),
                        bucket(24, "CUMULATIVE", "7.50", "7.71"), bucket(24, "QUARTERLY", "7.50", "7.50")],
            "signature": "p0Lr…eQ=="}
investor_participant = {
    "subscriberId": "fd.exampleapp.in", "role": "INVESTOR_APP", "legalName": "Example App Pvt Ltd",
    "distributionBasis": "Distribution agreement with each issuer", "actionGroups": ["DISCOVERY", "BOOKING", "SERVICING"],
    "capabilities": {"kycMethodsAccepted": ["ISSUER_HOSTED", "CKYC_LOOKUP"], "paymentModesAccepted": ["UPI", "NET_BANKING"],
                     "servicingActionsSupported": ["PREMATURE_FULL_WITHDRAWAL", "NOMINEE_UPDATE"],
                     "webhooksSupported": ["on_kyc_status", "on_action_required", "on_application_state_change", "on_payment_status",
                                           "on_refund_status", "on_deposit_booked", "on_lifecycle_event"], "etbCheckSupported": True},
    "declarationVersion": "3", "declarationEffectiveFrom": "2026-09-01T00:00:00+05:30"}
party = {"partyId": "PTY-1", "role": "HOLDER", "entityClass": "INDIVIDUAL_RESIDENT", "residencyStatus": "RESIDENT",
         "name": "Kamala Iyer", "holdingPattern": "SOLE", "operatorAuthority": "SELF"}
terms = {"principal": M("100000.00"), "tenure": T(12, "MONTH"), "payoutFrequency": "CUMULATIVE",
         "maturityInstruction": {"instruction": "CREDIT_TO_LINKED_ACCOUNT"}}
def env(action, msgid, ver, ts, reply=CONF):
    return {"envelopeVersion": "1.0", "payloadVersion": "1.0", "action": action, "mode": "ASYNC_ACK_CALLBACK",
            "originatorRole": "DEPOSIT_ISSUER", "originatorSubscriberId": MOCK, "recipientSubscriberId": "fd.exampleapp.in",
            "timestamp": ts, "transactionId": TXN, "messageId": msgid, "inReplyTo": reply, "ttl": "PT30S",
            "correlation": {"applicationId": APP, "quoteId": QT, "applicationVersion": ver}}
def application(state, ver, stages):
    return {"applicationId": APP, "state": state, "version": ver, "quoteId": QT,
            "quoteDigest": {"algorithm": "BLAKE2B-512-JCS", "value": "q7Lk…9A=="}, "schemeId": "M-1",
            "issuerSubscriberId": MOCK, "investorAppSubscriberId": "fd.exampleapp.in", "parties": [party], "depositTerms": terms,
            "stageStatus": stages, "expiresAt": "2026-09-17T11:15:00.000+05:30"}
cb_ok = {"fdEnvelope": env("on_application_confirm", "7e2a9b10-3c5d-4f8e-a1b2-9d0c4e6f7a35", 7, "2026-09-17T10:31:06.402+05:30"),
         "message": {"application": application("FUNDING_PENDING", 7, [
             {"stage": "REVIEW", "status": "SUCCESSFUL", "updatedAt": "2026-09-17T10:31:06.380+05:30"},
             {"stage": "FUNDING", "status": "PENDING", "obligedParty": "N-01 INVESTOR_APP", "updatedAt": "2026-09-17T10:31:06.380+05:30"}])}}
def cb_err(code, cls, reason, msg, field):
    return {"fdEnvelope": env("on_application_confirm", "9b41c2d7-5e60-4a8b-8f13-2c7d9e0a4b66", 6, "2026-09-17T10:31:06.402+05:30"),
            "message": {"application": application("KYC_COMPLETE", 6, [
                {"stage": "REVIEW", "status": "PENDING", "obligedParty": "N-01 INVESTOR_APP", "updatedAt": "2026-09-17T10:31:06.380+05:30"}]),
                "error": {"code": code, "class": cls, "reason": reason, "message": msg, "obligedParty": "N-01 INVESTOR_APP",
                          "retryable": False, "fieldPath": field}}}
finding = lambda layer, check, msg, **k: {"layer": layer, "check": check, **k, "message": msg}
mock_state = {"transactionId": TXN, "sessionId": "fds_8KQ2M7", "role": "DEPOSIT_ISSUER", "schemeId": "M-1",
              "application": {"applicationId": APP, "state": "KYC_COMPLETE", "version": 6},
              "quote": {"quoteId": QT, "termsDigest": "q7Lk…9A==", "validTill": "2026-09-17T10:48:31.180+05:30",
                        "depositTerms": "(the quoted principal, tenure, payout, maturity instruction)"},
              "consents": [{"purpose": "ELIGIBILITY_CHECK", "state": "GRANTED"}, {"purpose": "DEPOSIT_BOOKING", "state": "GRANTED"}],
              "kyc": {"status": "COMPLETED", "method": "ISSUER_HOSTED"}, "seen": {"c41f0d2e-…": "pending"}}

# ---------- the examples: (tab id, step title) -> [(summary, schema, language, body, note)] ----------
EX = {
 ('pack', 'Read and check the spec'): [("pack.lock", None, 'yaml', """version: 0.1.2
spec: openapi.yaml
specSha256: 3c9e4f0b…a71d
builtAt: 2026-09-10T12:00:00+05:30
files:            # every pack file is hashed too, so a session can name exactly what it ran
  journey.yaml: 51d2…09be
  supported-values.yaml: 8a10…c4f2""", "If the computed sha256 of openapi.yaml differs, start-up stops and logs both hashes.")],
 ('pack', 'Compile validators'): [("The validators built for one operation", None, 'text', """confirmApplication
  request     POST /applications/{applicationId}/confirm   body: fdEnvelope + message (quoteId, quoteDigest, depositTerms, confirmedAt)
  ack         202 Ack                                      status, transactionId, messageId, timestamp, error?
  error       4XX/5XX ErrorResponse                        fdEnvelope + error
  callback    on_application_confirm  ApplicationCallback  fdEnvelope + message.application (+ error, actionRequired)
  cb-reply    200 AckOnly""", None)],
 ('pack', 'Load the rest'): [("supported-values.yaml, journey.yaml, errors.yaml (excerpts; proposed content)", None, 'yaml', """# supported-values.yaml: built from x-fd-active-values; reserved values are listed so DV can warn
EntityClass: { active: [INDIVIDUAL_RESIDENT], reserved: [INDIVIDUAL_NRI, INDIVIDUAL_MINOR, HUF, CORPORATE, …] }
KycMethod:   { active: [ISSUER_HOSTED, CKYC_LOOKUP, EXISTING_RELATIONSHIP], reserved: [NETWORK_KYC_PROVIDER, AA_MEDIATED] }

# journey.yaml: L2 states, the actions allowed in each, timers (real value / test value)
KYC_COMPLETE:
  allow: [account.link, nominee.register, application.confirm, application.read, application.cancel]
  on:    { application.confirm: FUNDING_PENDING }
PARTY_PENDING:
  timer: { window: PT24H, test: PT2M, obliged: N-01 INVESTOR_APP, onExpire: on_sla_escalation }

# errors.yaml: how a finding becomes a reply
l0.signature:        { reply: NACK, class: PROTOCOL, http: 401, code: null }   # no catalogued code yet
l0.undeclaredGroup:  { reply: NACK, class: PARTICIPANT, http: 403, code: FD-PARTICIPANT-0003 }
l2.versionGuard:     { reply: callback, class: PROTOCOL, code: FD-PROTOCOL-0011, reason: STALE_APPLICATION_STATE }
l2.quoteDigest:      { reply: callback, class: PRODUCT,  code: FD-PRODUCT-0011, reason: QUOTE_DIGEST_MISMATCH }""",
   "The six codes here are the whole catalogue in the swagger. Signature, schema, ttl, consent and field-limit failures have a class and often a reason, but no code yet; errors.yaml leaves the code empty until the spec owners assign one.")],
 ('pack', 'Self-check, then freeze'): [("A self-check failure", None, 'text', """pack 0.1.2 self-check failed:
  skeletons.yaml › digest › item 6: block DIGESTS not found in blocks/
  templates/on_kyc_status.issuer.yaml: fails its validator at /message/kycStatus/status: must be one of COMPLETED, …
start-up stopped""", None)],

 ('session', 'Check the input'): [("A rejected request", None, 'http', """POST /fd/sessions
{ "subscriberId": "exampleapp", "role": "BUYER", "environment": "staging" }

400
{ "error": "invalid_request",
  "fields": [ { "path": "subscriberId", "message": "must be a hostname" },
              { "path": "role", "message": "must be INVESTOR_APP or DEPOSIT_ISSUER" } ] }""", "This is the workbench's own API, not an FD protocol message, so it uses plain HTTP errors, not FD error codes.")],
 ('session', 'Check the participant in the registry'): [("Registry lookup, and a refusal", None, 'http', """POST {REGISTRY_URL}/v2.0/lookup
{ "subscriber_id": "fd.exampleapp.in", "country": "IND" }

200   (fields abbreviated; FD's registry domain and type values are not fixed yet)
[ { "subscriber_id": "fd.exampleapp.in", "ukId": "k2", "status": "SUBSCRIBED",
    "signing_public_key": "MCowBQYDK2VwAyEA…", "valid_until": "2027-03-31T23:59:59.000Z" } ]

# not registered, wrong role, or no live key:
422
{ "error": "participant_not_eligible",
  "message": "fd.exampleapp.in has no live signing key in the staging registry" }""", None)],
 ('session', 'Get the frozen declaration'): [
   ("What getSnapshot() returns (investor app)", "snapshot", 'json', J({"subscriberId": "fd.exampleapp.in", "version": 3, "hash": "sha256:9f1c…e04a",
      "source": "NP_PORTAL", "certifiable": True, "participant": investor_participant, "schemes": [], "rateCards": [], "warnings": []}), None),
   ("A refusal: DV errors", None, 'http', """422
{ "error": "declaration_invalid",
  "errors": [ { "level": "error", "check": "dv.completeness",
                "fieldPath": "participant.capabilities.webhooksSupported",
                "message": "BOOKING is declared, so on_refund_status must be listed" } ],
  "fixIn": "NP Portal" }""", None)],
 ('session', 'Get the flows'): [("One flow from the list", None, 'json', J({
      "id": "M-1/booking/A", "group": "Scheme M-1 · generated by the mock issuer", "rule": "R20", "skeleton": "booking", "type": "main",
      "name": "Booking M-1 / A: Issuer hosted KYC, pays by UPI", "why": "BOOKING declared; one variant per KYC method and payment mode",
      "steps": [
        {"n": 1, "sender": "participant", "action": "consent.grant", "mode": "SYNC", "expect": {"outcome": "success", "state": "GRANTED", "purpose": "ELIGIBILITY_CHECK"}},
        {"n": 2, "sender": "participant", "action": "consent.grant", "mode": "SYNC", "expect": {"outcome": "success", "state": "GRANTED", "purpose": "DEPOSIT_BOOKING"}},
        {"n": 14, "sender": "participant", "action": "application.confirm", "mode": "ASYNC_ACK_CALLBACK",
         "expect": {"reply": "ACK", "l2": "pass", "callback": "on_application_confirm", "state": "FUNDING_PENDING", "callbackAcked": True}, "within": "PT30S"}],
      "stepCount": 23}), "Three of its 23 steps, as the flow generator builds them for this declaration (31 flows in all). A request and its callback are one step.")],

 ('intake', 'Ask NP Portal'): [("The same read for an issuer: participant, one scheme, its rate card", "decl", 'json', J({
      "participant": issuer_participant, "schemes": [scheme], "rateCards": [ratecard]}),
      "All three records are spec shapes (Participant, Scheme, RateCard), checked against the swagger by this page's tests. An issuer with several schemes sends one Scheme and one RateCard per scheme.")],
 ('intake', 'Shape'): [("A shape failure", None, 'json', J([
      finding("DV", "dv.shape", "must have required property 'minorUnits'", fieldPath="schemes[0].amountBounds.min", level="error"),
      finding("DV", "dv.shape", "must be one of BEFORE_FUNDING, AFTER_FUNDING, EITHER, NOT_REQUIRED", fieldPath="schemes[0].capabilities.vkycSequencing", level="error")]), None)],
 ('intake', 'Matches the registry'): [("A mismatch", None, 'json', J(finding("DV", "dv.registry", "the declaration says DEPOSIT_ISSUER; the registry entry for fd.exampleapp.in is INVESTOR_APP",
      fieldPath="participant.role", level="error")), None)],
 ('intake', 'Consistent with itself'): [("A gap in the rate card", None, 'json', J(finding("DV", "dv.consistency",
      "SCH-EXBANK-REGULAR-001 allows 24 months, but rate card RC-EXBANK-REGULAR-001-2026-09 has no QUARTERLY bucket for 24 months", fieldPath="rateCards[0].buckets", level="error")), None)],
 ('intake', 'Supported today'): [("A warning", None, 'json', J(finding("DV", "dv.supported",
      "INDIVIDUAL_NRI is reserved in 0.1.2: left out of flows and the certificate", fieldPath="schemes[0].capabilities.entityClassesAccepted[1]", level="warning")), None)],

 ('builder', 'Facts'): [("The facts for M-1 (investor app under test)", None, 'json', J({
      "participant": {"role": "INVESTOR_APP", "groups": ["DISCOVERY", "BOOKING", "SERVICING"], "etb": True, "kyc": ["ISSUER_HOSTED", "CKYC_LOOKUP"], "pay": ["UPI", "NET_BANKING"]},
      "schemes": [{"id": "M-1", "kyc": ["ISSUER_HOSTED", "CKYC_LOOKUP"], "pay": ["UPI", "NET_BANKING"], "vk": "AFTER_FUNDING", "vkw": "P2BD",
                   "nominationSupported": True, "autoRenew": True, "payout": ["CUMULATIVE", "QUARTERLY"], "servicing": ["PREMATURE_FULL_WITHDRAWAL", "NOMINEE_UPDATE"]}],
      "dropped": []}), None)],
 ('builder', 'Run the rules'): [("Which rules fired, and why", None, 'text', """R01  Discovery                      DISCOVERY declared
R02  Existing-customer booking      BOOKING declared and etbCheckSupported
R20  Booking ×2 on M-1              one variant per KYC method and payment mode (n = longest list = 2)
R22  Funded, video KYC lapses       M-1 vkycSequencing AFTER_FUNDING
R23  Booking, then renewal          M-1 autoRenewalSupported, AUTO_RENEW option, SERVICING declared
R16  —                              not fired: issuer-only rule
…    31 flows in all for this declaration (the flow generator's count)""", None)],
 ('builder', 'Instantiate the skeleton'): [("The chain after nesting is unfolded", None, 'text', """booking {kyc: ISSUER_HOSTED, pay: UPI, vk: AFTER_FUNDING, nominationSupported: true}
  head        CONSENT · QUOTE · APP_CREATE · ELIG_NTB · PARTY · KYC_ISSUER_HOSTED      (VKYC skipped: not BEFORE_FUNDING)
  to_confirm  ACCOUNT · NOMINEE · CONFIRM                                            (NO_NOMINEE skipped: nomination supported)
  booking     PAY · VKYC · BOOKED                                                    (VKYC kept: AFTER_FUNDING)
= 12 blocks""", None)],
 ('builder', 'Check the set'): [("A failed check", None, 'text', """build failed for snapshot fd.exampleapp.in v3:
  S02 coverage: payment mode NET_BANKING is declared but no flow uses it
  C02 sender: M-1/booking/B step 9, payment.instruct sent by the mock; spec x-fd-caller is N-01 INVESTOR_APP""",
   "These are the same machine checks the flow generator runs. A failure is a bug in the pack, so the session is refused rather than run with wrong flows.")],
 ('builder', 'Return'): [("What Session Manager stores", None, 'json', J({"sessionId": "fds_8KQ2M7", "pack": "0.1.2", "snapshot": 3,
      "flowsHash": "sha256:0b7e…41c9", "count": 31, "flows": ["discovery", "booking/etb", "M-1/booking/A", "M-1/booking/B", "…"]}), None)],

 ('edge', 'Find the operation and the session'): [("What it reads", None, 'json', J({
      "fd:sess:fds_8KQ2M7": {"roleUnderTest": "INVESTOR_APP", "mockPlays": "DEPOSIT_ISSUER", "mockSubscriberId": MOCK, "pack": "0.1.2", "snapshot": 3, "owner": "org_exampleapp"},
      "opIndex[POST /applications/{applicationId}/confirm]": {"action": "application.confirm", "mode": "ASYNC_ACK_CALLBACK", "caller": "N-01 INVESTOR_APP",
                                                              "group": "BOOKING", "versionGuard": "application", "callback": "on_application_confirm"}}), None)],
 ('edge', 'L0 · signature'): [("What gets verified, and a failure", None, 'text', """signing string (exactly these three lines):
(created): 1789620665
(expires): 1789620965
digest: BLAKE-512=Wm9wb3…kQ==        ← BLAKE-512 of the raw body bytes, base64

finding if it fails:
{ "layer": "L0", "check": "l0.signature", "class": "PROTOCOL",
  "message": "digest does not match the body: was it re-serialised after signing?" }
→ NACK, class PROTOCOL. The catalogue has no code for a bad signature yet (errors.yaml leaves it empty).""", None)],
 ('edge', 'L0 · sender and role'): [("A sender that doesn't match its key", None, 'json', J(finding("L0", "l0.sender",
      "signed with fd.exampleapp.in|k2, but originatorSubscriberId is fd.otherapp.in", **{"class": "PARTICIPANT"}, fieldPath="$.fdEnvelope.originatorSubscriberId")),
   "→ NACK, class PARTICIPANT. The catalogue's only PARTICIPANT code, FD-PARTICIPANT-0003, is for an undeclared servicing action (the NACK under \"A refusal\" below); a wrong sender has no code yet.")],
 ('edge', 'L0 · schema'): [("A schema failure", None, 'json', J([
      finding("L0", "l0.schema", "must have required property 'confirmedAt'", **{"class": "PROTOCOL"}, fieldPath="$.message"),
      finding("L0", "l0.schema", "must match pattern ^-?[0-9]+(\\.[0-9]+)?$", **{"class": "PROTOCOL"}, fieldPath="$.message.depositTerms.principal.amount")]),
   "Every error is collected, not just the first. The reply is a NACK, class PROTOCOL; no catalogued code yet.")],
 ('edge', 'L0 · envelope matches the route'): [("An expired message", None, 'json', J(finding("L0", "l0.envelope",
      "timestamp 10:31:05.120 + ttl PT30S passed at 10:31:35.120; received 10:31:41.006", **{"class": "PROTOCOL"}, fieldPath="$.fdEnvelope.ttl")), None)],
 ('edge', 'L0 · duplicate'): [("What the duplicate key holds", None, 'json', J({"key": "fd:dup:fd.exampleapp.in:c41f0d2e-8b7a-4e19-9f63-0a52d7e1b884",
      "value": {"bodyHash": "sha256:51aa…e3", "reply": {"status": 202, "body": {"status": "ACK", "transactionId": TXN, "messageId": CONF, "timestamp": "2026-09-17T10:31:05.188+05:30"}}},
      "ttl": 86400}), "Same messageId and same body: this stored reply is sent again and nothing else happens. Same messageId, different body: NACK.")],
 ('edge', 'L1'): [("An L1 finding, and where it ends up", None, 'text', """finding (the investor's address is over the issuer's declared limit):
{ "layer": "L1", "check": "l1.fieldConstraint", "class": "PROTOCOL", "reason": "FIELD_CONSTRAINT_VIOLATED",
  "fieldPath": "$.message.parties[0].address.line1", "message": "47 characters; Address.line1 maxLength is 40" }

reply now:   202 ACK (L1 never changes the ACK)
then:        the callback of that step carries message.error with class PROTOCOL, reason FIELD_CONSTRAINT_VIOLATED,
             retryable false, fieldPath as above. The catalogue has no code for it yet.""", None)],

 ('mock', 'L2 · state machine'): [("The journey entry it uses (proposed content)", None, 'yaml', """KYC_COMPLETE:
  allow: [account.link, nominee.register, application.confirm, application.read, application.cancel]
  on:    { application.confirm: FUNDING_PENDING }
# payment.instruct here would be out of order: an L2 finding, returned in the callback""", None)],
 ('mock', 'L2 · version guard'): [("The callback when the version is stale", "body:ApplicationCallback", 'json',
      J(cb_err("FD-PROTOCOL-0011", "PROTOCOL", "STALE_APPLICATION_STATE", "applicationVersion 5 was sent; the application is at version 6",
               "$.fdEnvelope.correlation.applicationVersion")), "The state does not change (still KYC_COMPLETE, version 6), and the error says why.")],
 ('mock', 'L2 · preconditions'): [("Where a precondition exists", None, 'text', """eligibility.check   x-fd-precondition: A GRANTED Consent with purpose ELIGIBILITY_CHECK naming this issuer.
kyc.status.read     x-fd-precondition: A GRANTED Consent with purpose KYC or ELIGIBILITY_CHECK naming this issuer.

no such consent in fd:mock → finding
{ "layer": "L2", "check": "l2.precondition", "class": "CONSENT", "reason": "CONSENT_ABSENT_OR_EXPIRED",
  "message": "no GRANTED consent with purpose ELIGIBILITY_CHECK naming mock-issuer.fd.workbench.example" }
(class and reason are in the spec; a code is not)""", None)],
 ('mock', 'L2 · cross-message rules'): [("The callback when the digest is wrong", "body:ApplicationCallback", 'json',
      J(cb_err("FD-PRODUCT-0011", "PRODUCT", "QUOTE_DIGEST_MISMATCH", "quoteDigest is not the digest of quote QT-MOCK-77120031",
               "$.message.quoteDigest")), None)],
 ('mock', 'Save the new state'): [("The state after", None, 'json', J({"application": {"applicationId": APP, "state": "FUNDING_PENDING", "version": 7},
      "seen": {"c41f0d2e-…": "done"}, "nextMock": "on_application_confirm"}), None)],
 ('mock', 'Render the callback when asked'): [("The full callback (every field)", "body:ApplicationCallback", 'json', J(cb_ok),
      "The whole application, as the spec requires: a recipient that missed an earlier callback can rebuild everything from this one.")],

 ('recorder', 'L3 result added later'): [("The update", None, 'json', J({"$set": {"layers.l3": {"status": "pass", "expected": "application.confirm from the participant, ACK, L2 pass", "decidedAt": "2026-09-17T10:31:05.230+05:30"}}}), None)],

 ('runner', 'Step result arrives'): [("What the Mock Engine passes", None, 'json', J({"transactionId": TXN, "messageId": CONF, "action": "application.confirm",
      "sender": "participant", "reply": "ACK", "layers": {"l0": [], "l1": [], "l2": []}, "stateAfter": "FUNDING_PENDING"}), None)],
 ('runner', 'L3'): [("Expected against actual", None, 'text', """step 14 expects   participant sends application.confirm · reply ACK · L2 pass · within PT30S of step 13
                  then the mock's on_application_confirm, acknowledged by the participant
step 14 got       application.confirm · ACK · L2 pass · 4.2 s after step 13; callback ACKed 0.2 s after sending
→ PASS

a refusal step (R44, wrong digest) expects   … L2 FD-PRODUCT-0011 in the callback
if it got L2 pass                             → FAIL: "expected FD-PRODUCT-0011; the confirm was accepted\"""", None)],
 ('runner', 'Wait for the participant\'s ACK'): [("When the ACK never comes", None, 'json', J({"step": 14, "status": "FAIL", "kind": "missing_message",
      "detail": "no Ack for on_application_confirm within PT30S (5 delivery attempts)"}), None)],
 ('outbound', 'Take the job'): [("The job", None, 'json', J({"type": "SEND_FD_MESSAGE", "sessionId": "fds_8KQ2M7", "runId": "run_31", "step": 14,
      "action": "on_application_confirm", "transactionId": TXN, "inReplyTo": CONF, "attempt": 1, "maxAttempts": 5}), None)],
 ('outbound', 'Find where to send'): [("Resolving the URL", None, 'text', """fdEnvelope.originatorCallbackUrl of the request, if sent  →  https://fd.exampleapp.in/fd/v0.1
else the registry entry's subscriber_url for fd.exampleapp.in
POST {that}/on_application_confirm""", None)],
 ('outbound', 'Sign'): [("The header it builds", None, 'text', """Authorization: Signature keyId="mock-issuer.fd.workbench.example|m1|ed25519",algorithm="ed25519",
  created="1789620666",expires="1789620966",headers="(created)(expires)digest",signature="hT9c…0g=="
signed over the exact bytes that are sent: they are serialised once and never touched again""", None)],

 ('cert', 'Evaluate'): [("The verdict", None, 'json', J({"runId": "run_77", "flows": {"total": 31, "passed": 31}, "webhooksExercised": 7,
      "undeclaredRefused": True, "unsupportedRejected": True, "recordingGaps": 0, "verdict": "PASS"}), None)],
 ('cert', 'Build and sign'): [("The certificate", None, 'json', J({"certificateId": "FDC-2026-000117", "subscriberId": "fd.exampleapp.in", "role": "INVESTOR_APP",
      "protocolVersion": "0.1.2", "pack": "sha256:3c9e…a71d", "snapshot": {"version": 3, "hash": "sha256:9f1c…e04a"},
      "capabilities": {"groups": ["DISCOVERY", "BOOKING", "SERVICING"], "kyc": ["ISSUER_HOSTED", "CKYC_LOOKUP"], "pay": ["UPI", "NET_BANKING"]},
      "flows": 31, "issuedAt": "2026-09-18T16:20:00+05:30", "status": "VALID",
      "signature": {"alg": "ed25519", "keyId": "workbench|w1|ed25519", "over": "JCS of every field above", "value": "s1Gn…kA=="}}), None)],
 ('cert', 'Tell NP Portal'): [("The call (proposed)", None, 'http', """POST {NP_PORTAL_URL}/v1/fd/certificates
{ "subscriberId": "fd.exampleapp.in", "certificateId": "FDC-2026-000117", "status": "VALID",
  "verifyUrl": "https://workbench.example/fd/certificates/FDC-2026-000117" }""", "The NP Portal API is still to be agreed (plan, Still open).")],
 ('cert', 'Verify'): [("What anyone gets back", None, 'http', """GET /fd/certificates/FDC-2026-000117
200
{ "certificate": { …as issued… }, "status": "VALID", "signatureValid": true, "supersededBy": null }""", None)],
 ('x-uib', 'Forward'): [("What FD Service receives", None, 'http', """POST {FD_SERVICE}/fd/sessions
x-user-id: u_2291
x-org-id: org_exampleapp          ← from resolveSessionOwner(), never from the browser's body
{ "subscriberId": "fd.exampleapp.in", "role": "INVESTOR_APP", "environment": "staging" }""", None)],
}

def block(summary, schema, lang, body, note):
    attr = f' data-schema="{schema}"' if schema else ''
    n = f'<p class="exn">{html.escape(note)}</p>' if note else ''
    return f'<details class="ex" data-gen{attr} data-lang="{lang}"><summary>{html.escape(summary)}</summary>{n}<pre><code>{html.escape(body)}</code></pre></details>\n'

missing = []
for (tab, title), exs in EX.items():
    a = src.find(f'<section class="tab" id="{tab}"'); b = src.find('</section>', a)
    sec = src[a:b]
    i = sec.find(f'<li><b>{html.escape(title, quote=False)}</b>')
    if a < 0 or i < 0: missing.append(f'{tab} › {title}'); continue
    j = sec.find('</li>', i)
    sec = sec[:j] + ''.join(block(*e) for e in exs) + sec[j:]
    src = src[:a] + sec + src[b:]
if missing: sys.exit('steps not found: ' + '; '.join(missing))

css = """details.ex{margin:8px 0 4px;border:1px solid var(--rule);border-radius:8px;background:var(--card)}
details.ex>summary{cursor:pointer;list-style:none;padding:8px 12px;color:var(--cob);font-weight:600;font-size:14.5px;display:flex;gap:8px;align-items:baseline}
details.ex>summary::-webkit-details-marker{display:none}
details.ex>summary::before{content:"▸";flex:none}details.ex[open]>summary::before{content:"▾"}
details.ex[open]>summary{border-bottom:1px solid var(--rule)}
details.ex .exn{margin:0;padding:8px 12px 0;font-size:14px;color:var(--mute)}
details.ex pre{margin:8px 0 0;border-radius:0 0 8px 8px;max-height:560px;overflow:auto}
.exbar{display:flex;gap:8px;justify-content:flex-end;margin:4px 0 8px}
"""
src = re.sub(r'/\* EXAMPLES \*/.*?/\* /EXAMPLES \*/\n', '', src, flags=re.S)
src = src.replace('</style>', '/* EXAMPLES */\n' + css + '/* /EXAMPLES */\n</style>', 1)
open(path, 'w', encoding='utf-8').write(src)
print(f'added {sum(len(v) for v in EX.values())} examples to {len(EX)} steps')
