# APNA FUND — 70% Loan Cap Security Review

## Scope
This review is for the `loan-cap-safe-lock` branch only. Do not merge this branch into `main` until the redesign and tests are complete.

## Current findings (2026-12-05)
- The Admin app stores the complete business ledger in browser localStorage and mirrors it to Firestore as one document: `groupData/main` with a `payload` containing arrays such as members, savings, and loans.
- The displayed 70% cap is calculated in browser JavaScript from those arrays:
  - Verified savings are summed from `db.savings`.
  - Outstanding principal is summed from Approved/Paid loans.
  - Pending Approval loans are reserved.
- Firestore Rules cannot independently sum/filter the arrays inside `groupData/main`. Therefore the browser calculation is not a tamper-resistant authorization check.
- The `safe-member-voting` branch still has client-side approval logic and a Firestore rule that permits an Admin to change a pending request to Approved. It is not proof of secure 70% enforcement.
- This branch (`loan-cap-safe-lock`) intentionally disables approval in the UI and only permits Admin rejection of a pending request through the Rules.
- The separate `loanRequests` collection is currently used for applications and rejection status, not as the authoritative savings/loan ledger.

## Proposed redesign (not implemented)
1. Preserve the existing `groupData/main` payload as a read/backup source during migration; do not delete or overwrite it during testing.
2. Introduce individual, immutable ledger records for verified savings, loan approvals, and principal repayments. Use stable IDs and store amounts as integer paise (not floating-point rupees).
3. Maintain one authoritative fund-counter document with verified savings total, outstanding principal, and pending loan reserve.
4. Make each ledger transition and its corresponding counter update atomic. Firestore Rules must validate the before/after values with document lookups and `getAfter()`; users must not be able to write a counter independently or rewrite historical ledger entries.
5. Loan approval must reserve/consume principal only when the same atomic operation proves:
   `outstandingPrincipal + pendingReserve + requestedPrincipal <= floor(verifiedSavings * 70 / 100)`.
6. Rejection releases a pending reserve. Repayment reduces outstanding principal only by the verified principal portion; interest payments must not reduce principal.
7. Rebuild dashboard/member summaries from the authoritative ledger. Summary documents are display-only and must never be used as the source of truth for authorization.

## Required tests before enabling approval
- Savings: Pending does not increase verified fund; Verified increases it exactly once; duplicate/replay and amount edits are rejected.
- Cap boundary: exact 70% is allowed; one paisa above is rejected.
- Multiple pending requests: reserves cannot collectively exceed the cap.
- Concurrent approvals: two simultaneous requests cannot both pass using the same available balance.
- Repayment: principal repayment frees cap; interest-only repayment does not.
- Rejection/cancellation: pending reserve is released exactly once.
- Authorization: members cannot approve, reject, alter savings, or edit counters; only Admin can perform allowed transitions.
- Tampering: direct Firestore writes that skip the atomic ledger/counter operation are denied.
- Migration: reconcile old arrays against the new ledger before cutover; keep a recoverable backup and verify totals.

## Safety status
Loan approval remains disabled until the redesigned rules and transaction flow pass the tests above. No real-money data should be entered during this test phase.

## Additional code audit (2026-12-05)
- The repository contains `functions/index.js` with an older callable `finalizeLoan` function. It still contains the previous all-member voting checks and reads the legacy `groupData/main` arrays for the 70% calculation.
- The current `loan-cap-safe-lock` frontend does not call this function; it blocks approval and allows only Admin rejection through Firestore Rules.
- The existing callable function is not a ready fix: its voting behavior conflicts with the current Admin-only approval rule, and it is not deployed. Deploying Firebase Cloud Functions requires a billing-enabled Firebase plan; this project is being kept on Spark/free, so do not attempt deployment or enable billing.
- A robust no-billing implementation still needs a redesigned authoritative ledger/counter flow. Savings verification must update the authoritative verified-fund counter through a trusted path too; changing only the loan-approval function would leave the counter untrustworthy.
- No production files or live Firebase data were changed during this audit.
