# APNA FUND V3 – staged security patch

## What this patch changes
- The browser no longer directly changes a loan request's final status.
- Final approval/rejection is routed through a callable Cloud Function.
- The function checks the configured Admin UID, approved member profiles, every eligible vote, borrower exclusion, and the 70% lending cap using the Cloud group snapshot.
- Firestore client rules deny direct loan status updates and immutable vote edits.

## Important compatibility requirement
The current Admin group snapshot stores members in `payload.members`. Before deploying, each active member object in that array must include its Firebase Auth UID as `uid`, and a matching `members/{uid}` profile must have `approved: true`, `role: "member"`, and the same `memberId`. The current V2 member-add form does not yet enforce this mapping. Do not deploy these rules until that data migration is completed and tested in a Firebase Emulator.

## Deploy only after review
1. Install Firebase CLI and initialize Functions in the project.
2. Set the Functions environment variable `ADMIN_UID` to the actual Admin Auth UID.
3. Deploy Functions first.
4. Test in Firebase Emulator: missing vote, negative vote, borrower self-vote, unapproved member, >70% cap, repeat finalize, and valid unanimous approval.
5. Only then publish `firestore-v3.rules`.
6. The HTML calls `finalizeLoan` in `asia-south1`.

## Not complete in this patch
Private member ledgers, secure Storage uploads, legally valid e-sign/DSC, scheduled reminders, audit export, full reconciliation of local legacy data, and an independent security audit remain outstanding. This is not production-ready and must not be used for real money or identity documents.
