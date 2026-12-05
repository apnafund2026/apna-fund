# APNA FUND — Ledger V1 design (draft, not deployed)

Date: 2026-12-05  
Branch: `loan-cap-safe-lock`  
Status: design only. No application code, Firestore rules, live Firebase data, or production deployment changed by this document.

## Goal

Keep the existing Admin-only loan decision model and enforce the 70% lending ceiling using Firestore transactions plus Security Rules, without Firebase Cloud Functions or a billing upgrade. This is a proposed design, not yet implemented or security-tested.

## Why the current data model cannot enforce the cap

The current app stores savings and loans as arrays inside `groupData/main.payload`. Firestore Rules cannot safely aggregate arbitrary array entries to calculate verified savings, outstanding principal, and pending reservations. A browser-side calculation is useful for display, but is not an authoritative security check.

## Proposed authoritative documents

All amounts are integer paise (for example ₹1,000 = 100000), not floating-point rupees.

- `fundState/main`
  - `verifiedSavingsPaise`: total savings verified by Admin
  - `loanPrincipalOutstandingPaise`: principal of approved loans not yet repaid
  - `pendingLoanReservedPaise`: amount reserved by pending applications
  - `updatedAt`
- `savingsLedger/{entryId}` (append-only)
  - `memberId`, `amountPaise`, `status` (initially Pending; verification recorded as a separate immutable event or controlled transition), `createdAt`, `verifiedAt`, `verifiedBy`
- `loanRequests/{loanId}`
  - immutable borrower/amount/date/due details; status transitions Pending Approval → Approved or Not Approved only
- `loanLedger/{entryId}` (append-only)
  - loan approval and principal repayment events, each with `loanId`, `amountPaise`, `kind`, `createdAt`, `createdBy`

## Required invariants

1. `verifiedSavingsPaise >= 0`, `loanPrincipalOutstandingPaise >= 0`, and `pendingLoanReservedPaise >= 0`.
2. At every committed write:  
   `loanPrincipalOutstandingPaise + pendingLoanReservedPaise <= floor(verifiedSavingsPaise * 70 / 100)`.
3. Verifying a savings entry must atomically create its verification ledger event and increase `verifiedSavingsPaise` by exactly the same paise amount.
4. Creating a pending loan request must atomically reserve its amount; rejecting it must release that reservation.
5. Approving a pending request must atomically change its status, release its pending reservation, and increase outstanding principal by the same amount. It must not change the total committed amount (outstanding + reserved).
6. Recording principal repayment must atomically create a repayment event and reduce outstanding principal by exactly the principal portion paid. Interest payment never reduces principal.
7. All writes are authenticated Admin-only except a member may create their own pending loan request. Members cannot write fund totals, savings verification, approvals, repayments, or ledger events.
8. All multi-document changes must use a Firestore transaction/batch. Security Rules must use `getAfter()` to verify paired document changes; the shared `fundState/main` document is the contention point so concurrent approvals cannot both pass against a stale balance.
9. Loan decisions remain Admin-only. No member voting is part of this design.

## Safe migration sequence

1. Keep the existing `groupData/main` payload as the legacy display/backup source; do not delete or rewrite it.
2. Build a read-only migration preview that compares legacy Verified savings and active loan principal with the proposed ledger totals.
3. Admin reviews and confirms the preview. Only then create the initial `fundState/main` and ledger seed records in a one-time controlled migration.
4. Add Rules for the new collections and paired writes; test with the Firebase Emulator Suite (allowed/denied cases, concurrent approvals, duplicate IDs, rejected requests, repayments, and savings verification).
5. Add new UI actions using Firestore transactions. Keep loan approval disabled until every emulator test and a separate staging Firebase test pass.
6. Only after explicit owner approval consider deploying Rules. Do not merge to `main` or change the public site automatically.

## Important limitations / open decisions

- This is a draft architecture, not an assurance that the Rules are already correct. The actual Rules and transaction implementation must be written and tested together.
- A Firestore client transaction can be blocked by Security Rules; every document read/write path and `getAfter()` condition must be tested in the Emulator.
- Existing legacy records may contain inconsistent interest/principal calculations. The earlier ₹100 loan display changed from ₹12 interest to ₹0.13, so migration must reconcile principal and interest separately and must not silently recalculate old balances.
- Decide whether pending loan applications reserve the 70% limit immediately. This draft says yes, to prevent several pending applications collectively exceeding the available limit.
- Do not put real member documents, passwords, bank credentials, or real money records into the test system before migration and security testing are complete.
- No Cloud Functions deployment or Firebase billing upgrade is proposed.

## Acceptance tests before enabling approval

- With ₹1,000 verified savings, cap is ₹700; ₹700 approval passes and ₹701 fails.
- If ₹600 principal is outstanding and ₹100 is reserved, another ₹1 request fails.
- Two simultaneous ₹400 approvals against a ₹700 cap cannot both commit.
- Rejecting a ₹100 pending request releases exactly ₹100.
- Approving a ₹100 pending request moves ₹100 from reserved to outstanding without double-counting.
- A member cannot modify fundState, savings verification, loan status, ledger events, or repayment records.
- An Admin UI/browser request that omits the paired ledger/counter write is rejected by Rules.
- Duplicate retries do not double-count any amount.
- Principal repayment reduces principal only; interest repayment does not increase available principal capacity.

