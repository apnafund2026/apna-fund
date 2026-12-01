# APNA FUND – Admin-only loan approval (Spark plan)

## Changes in this branch
- Member login uses Member ID + password (Firebase Email/Password Auth). No SMS OTP is used.
- Admin login remains Admin email + password.
- Members no longer see loan voting controls.
- Approved members can submit a Member Loan application from the Member Portal; they can view only their own application status.
- Added a private “My Account / मेरा हिसाब” panel: each member reads only their own published savings entries, loan balances, interest, repayments and payment history. Admin publishes per-member summaries after cloud saves and on Admin login.
- Admin can refresh the loan-request inbox, then approve or reject each request. Member loan requests are tied to the authenticated member UID and Member ID in Firestore Rules.
- Only the authenticated Admin may approve or reject a pending loan request.
- Firestore rules allow only the Admin to change a pending request's status to Approved or Not Approved.
- The app still checks the 70% lending limit before Admin approval.

## Firebase plan and limitations
- This build does not call Firebase Cloud Functions, so this workflow does not require deploying Functions or upgrading to Blaze.
- Keep the Firebase project on Spark. Do not add billing or upgrade the plan.
- The 70% lending-cap check currently runs in the app before approval. Firestore Security Rules cannot safely aggregate the complete savings and loan ledger, so this cap is not a tamper-proof server-side financial control. Do not use this prototype for real lending until a trusted backend solution is designed within the chosen budget.
- Member registration still creates a Firebase Email/Password account and a pending registration request. Admin approval creates the member profile.

## Deploy only after review and testing
1. Review this branch and test the HTML with a separate test Firebase project or non-production test records.
2. Confirm the Admin UID in the HTML and Firestore rules is the intended Admin account.
3. Merge this branch only after reviewing the changes.
4. Publish the updated Firestore Rules from `firestore-v3.rules` in Firebase Console.
5. Publish the updated `test-v3.html` through the chosen GitHub Pages workflow.
6. Test Member ID + password login, pending registration, Admin approval/rejection, member loan request creation, own-status visibility, Admin request inbox and approval/rejection, and cross-member access restrictions.
7. Confirm Firebase remains on Spark; do not deploy or enable Cloud Functions.

## Not production-ready
Secure document Storage uploads, legally valid e-sign/DSC, scheduled reminders, robust server-side financial calculations and 70% cap enforcement, complete audit export, migration of legacy records, and independent security review remain outstanding. The new private account ledger is code-added but has not been runtime-tested or published to Firebase; its Firestore rule must be published before member access can work. Do not enter real money records or identity documents until these controls are implemented and reviewed.
