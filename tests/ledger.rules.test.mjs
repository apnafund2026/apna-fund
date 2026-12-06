import { readFile } from "node:fs/promises";
import { before, after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails
} from "@firebase/rules-unit-testing";
import {
  doc, collection, setDoc, updateDoc, runTransaction, serverTimestamp, getDoc, getDocs, writeBatch, query, where
} from "firebase/firestore";

const PROJECT_ID = "demo-apna-fund";
const ADMIN_UID = "s6K2AHjAqvdGRKhQ3ryrz2GPyAC3";
const MEMBER_UID = "test-member-001";
let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: await readFile(new URL("../firestore.ledger-v1.rules", import.meta.url), "utf8")
    }
  });
});

after(async () => { await env.cleanup(); });

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, "members", MEMBER_UID), {
      memberId: "AF001", approved: true, role: "member"
    });
    await setDoc(doc(db, "publicInvites", "A1B2C3D4E5F6"), {
      memberId: "AF002", status: "Invited"
    });
    await setDoc(doc(db, "fundState/main"), {
      verifiedSavingsPaise: 100000,
      loanPrincipalOutstandingPaise: 0,
      pendingLoanReservedPaise: 0,
      lastOperationId: "seed",
      lastOperationKind: "SEED"
    });
  });
});

async function reserve(db, loanId, amountPaise, uid = MEMBER_UID) {
  return runTransaction(db, async tx => {
    const stateRef = doc(db, "fundState/main");
    const loanRef = doc(db, "ledgerLoanRequests", loanId);
    const stateSnap = await tx.get(stateRef);
    const s = stateSnap.data();
    tx.set(loanRef, {
      borrowerUid: uid,
      borrowerMemberId: "AF001",
      amountPaise,
      status: "Pending Approval",
      createdAt: new Date().toISOString()
    });
    tx.update(stateRef, {
      pendingLoanReservedPaise: s.pendingLoanReservedPaise + amountPaise,
      lastOperationId: loanId,
      lastOperationKind: "LOAN_RESERVED",
      updatedAt: serverTimestamp()
    });
  });
}

test("one-time migration seed requires a paired manifest and obeys the 70% cap", async () => {
  await env.clearFirestore();
  const adminDb = env.authenticatedContext(ADMIN_UID).firestore();
  await assertSucceeds(runTransaction(adminDb, async tx => {
    const stateRef = doc(adminDb, "fundState/main");
    const manifestRef = doc(adminDb, "migrationSeed/main");
    tx.set(manifestRef, {
      verifiedSavingsPaise: 100000,
      loanPrincipalOutstandingPaise: 20000,
      pendingLoanReservedPaise: 10000,
      legacySavingsCount: 1,
      legacyLoanCount: 2,
      source: "legacy-admin-preview",
      createdAt: serverTimestamp()
    });
    tx.set(stateRef, {
      verifiedSavingsPaise: 100000,
      loanPrincipalOutstandingPaise: 20000,
      pendingLoanReservedPaise: 10000,
      lastOperationId: "initial",
      lastOperationKind: "MIGRATION_SEED",
      updatedAt: serverTimestamp()
    });
  }));
  await assertFails(runTransaction(adminDb, async tx => {
    tx.set(doc(adminDb, "migrationSeed/main"), {
      verifiedSavingsPaise: 100000, loanPrincipalOutstandingPaise: 70000,
      pendingLoanReservedPaise: 1, legacySavingsCount: 1, legacyLoanCount: 1,
      source: "legacy-admin-preview", createdAt: serverTimestamp()
    });
    tx.set(doc(adminDb, "fundState/main"), {
      verifiedSavingsPaise: 100000, loanPrincipalOutstandingPaise: 70000,
      pendingLoanReservedPaise: 1, lastOperationId: "initial",
      lastOperationKind: "MIGRATION_SEED", updatedAt: serverTimestamp()
    });
  }));
});

test("members cannot create a migration seed", async () => {
  await env.clearFirestore();
  const memberDb = env.authenticatedContext(MEMBER_UID).firestore();
  await assertFails(setDoc(doc(memberDb, "migrationSeed/main"), {
    verifiedSavingsPaise: 100000, loanPrincipalOutstandingPaise: 0,
    pendingLoanReservedPaise: 0, legacySavingsCount: 0, legacyLoanCount: 0,
    source: "legacy-admin-preview", createdAt: serverTimestamp()
  }));
});

test("₹700 cap: ₹700 reserve passes, ₹701 reserve is rejected", async () => {
  const db = env.authenticatedContext(MEMBER_UID).firestore();
  await assertSucceeds(reserve(db, "loan-700", 70000));
  await assertFails(reserve(db, "loan-701", 70100));
});


test("two concurrent reservations cannot exceed the 70 percent cap", async () => {
  const db = env.authenticatedContext(MEMBER_UID).firestore();
  const results = await Promise.allSettled([
    reserve(db, "concurrent-a", 40000),
    reserve(db, "concurrent-b", 40000)
  ]);
  const successes = results.filter(x => x.status === "fulfilled");
  assert.equal(successes.length, 1);
  const state = (await getDoc(doc(db, "fundState/main"))).data();
  assert.equal(state.pendingLoanReservedPaise, 40000);
  assert.ok(state.pendingLoanReservedPaise <= 70000);
});

test("a loan request without its paired fund-state reservation is rejected", async () => {
  const db = env.authenticatedContext(MEMBER_UID).firestore();
  await assertFails(setDoc(doc(db, "ledgerLoanRequests", "unpaired"), {
    borrowerUid: MEMBER_UID, borrowerMemberId: "AF001",
    amountPaise: 1000, status: "Pending Approval", createdAt: new Date().toISOString()
  }));
});

test("a member can read only their own Ledger loan request", async () => {
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, "ledgerLoanRequests", "own-loan"), {
      borrowerUid: MEMBER_UID, borrowerMemberId: "AF001",
      amountPaise: 10000, status: "Pending Approval"
    });
    await setDoc(doc(db, "ledgerLoanRequests", "other-loan"), {
      borrowerUid: "another-member", borrowerMemberId: "AF002",
      amountPaise: 20000, status: "Pending Approval"
    });
  });
  const memberDb = env.authenticatedContext(MEMBER_UID).firestore();
  await assertSucceeds(getDoc(doc(memberDb, "ledgerLoanRequests/own-loan")));
  await assertFails(getDoc(doc(memberDb, "ledgerLoanRequests/other-loan")));
  const adminDb = env.authenticatedContext(ADMIN_UID).firestore();
  await assertSucceeds(getDoc(doc(adminDb, "ledgerLoanRequests/other-loan")));
});




test("members cannot read Admin loan repayment records", async () => {
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), "ledgerLoanRepayments", "private-repayment"), {
      loanId: "loan-1", amountPaise: 10000, interestPaise: 2000, principalPaise: 8000
    });
  });
  const memberDb = env.authenticatedContext(MEMBER_UID).firestore();
  await assertFails(getDoc(doc(memberDb, "ledgerLoanRepayments/private-repayment")));
  const adminDb = env.authenticatedContext(ADMIN_UID).firestore();
  await assertSucceeds(getDoc(doc(adminDb, "ledgerLoanRepayments/private-repayment")));
});

test("members cannot read individual savings ledger entries", async () => {
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, "savingsLedger", "private-entry"), {
      kind: "SAVINGS_VERIFIED", amountPaise: 50000, memberId: "AF002",
      month: "2026-12", utr: "UTR123456", paymentDate: "2026-12-05"
    });
  });
  const memberDb = env.authenticatedContext(MEMBER_UID).firestore();
  await assertFails(getDoc(doc(memberDb, "savingsLedger/private-entry")));
  const adminDb = env.authenticatedContext(ADMIN_UID).firestore();
  await assertSucceeds(getDoc(doc(adminDb, "savingsLedger/private-entry")));
});

test("legacy loan records are private to their borrower and Admin", async () => {
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, "loanRequests", "own-legacy"), {
      borrowerUid: MEMBER_UID, borrowerMemberId: "AF001", amount: 500,
      status: "Pending Approval"
    });
    await setDoc(doc(db, "loanRequests", "other-legacy"), {
      borrowerUid: "another-member", borrowerMemberId: "AF002", amount: 900,
      status: "Pending Approval"
    });
  });
  const memberDb = env.authenticatedContext(MEMBER_UID).firestore();
  await assertSucceeds(getDoc(doc(memberDb, "loanRequests/own-legacy")));
  await assertFails(getDoc(doc(memberDb, "loanRequests/other-legacy")));
  const adminDb = env.authenticatedContext(ADMIN_UID).firestore();
  await assertSucceeds(getDoc(doc(adminDb, "loanRequests/other-legacy")));
});

test("member cannot write the authoritative fund state or savings ledger", async () => {
  const db = env.authenticatedContext(MEMBER_UID).firestore();
  await assertFails(updateDoc(doc(db, "fundState/main"), {
    verifiedSavingsPaise: 99999999
  }));
  await assertFails(setDoc(doc(db, "savingsLedger", "fake"), {
    kind: "SAVINGS_VERIFIED", amountPaise: 99999999, memberId: "AF001"
  }));
});

test("admin savings verification must pair the event and exact aggregate increment", async () => {
  const db = env.authenticatedContext(ADMIN_UID).firestore();
  await assertSucceeds(runTransaction(db, async tx => {
    const stateRef = doc(db, "fundState/main");
    const eventRef = doc(db, "savingsLedger", "save-1");
    const snap = await tx.get(stateRef);
    const s = snap.data();
    tx.set(eventRef, {
      kind: "SAVINGS_VERIFIED", amountPaise: 50000,
      memberId: "AF001", month: "2026-12", utr: "UTR123456",
      paymentDate: "2026-12-05", createdAt: new Date().toISOString()
    });
    tx.update(stateRef, {
      verifiedSavingsPaise: s.verifiedSavingsPaise + 50000,
      lastOperationId: "save-1",
      lastOperationKind: "SAVINGS_VERIFIED",
      updatedAt: serverTimestamp()
    });
  }));
  const state = (await getDoc(doc(db, "fundState/main"))).data();
  assert.equal(state.verifiedSavingsPaise, 150000);
});

test("admin cannot approve a loan without atomically moving reserve to outstanding", async () => {
  const memberDb = env.authenticatedContext(MEMBER_UID).firestore();
  await assertSucceeds(reserve(memberDb, "loan-1", 40000));
  const adminDb = env.authenticatedContext(ADMIN_UID).firestore();
  await assertFails(updateDoc(doc(adminDb, "ledgerLoanRequests", "loan-1"), {
    status: "Approved", finalizedBy: ADMIN_UID, finalizedAt: new Date()
  }));
});

test("reject releases exactly the reserved amount", async () => {
  const memberDb = env.authenticatedContext(MEMBER_UID).firestore();
  await assertSucceeds(reserve(memberDb, "loan-reject", 30000));
  const adminDb = env.authenticatedContext(ADMIN_UID).firestore();
  await assertSucceeds(runTransaction(adminDb, async tx => {
    const stateRef = doc(adminDb, "fundState/main");
    const loanRef = doc(adminDb, "ledgerLoanRequests/loan-reject");
    const [stateSnap, loanSnap] = await Promise.all([tx.get(stateRef), tx.get(loanRef)]);
    const s = stateSnap.data(), loan = loanSnap.data();
    tx.update(loanRef, {
      status: "Not Approved", finalizedBy: ADMIN_UID, finalizedAt: serverTimestamp()
    });
    tx.update(stateRef, {
      pendingLoanReservedPaise: s.pendingLoanReservedPaise - loan.amountPaise,
      lastOperationId: "loan-reject",
      lastOperationKind: "LOAN_REJECTED",
      updatedAt: serverTimestamp()
    });
  }));
  const state = (await getDoc(doc(adminDb, "fundState/main"))).data();
  assert.equal(state.pendingLoanReservedPaise, 0);
});

test("approval moves reserved principal to outstanding without changing committed total", async () => {
  const memberDb = env.authenticatedContext(MEMBER_UID).firestore();
  await assertSucceeds(reserve(memberDb, "loan-approve", 25000));
  const adminDb = env.authenticatedContext(ADMIN_UID).firestore();
  await assertSucceeds(runTransaction(adminDb, async tx => {
    const stateRef = doc(adminDb, "fundState/main");
    const loanRef = doc(adminDb, "ledgerLoanRequests/loan-approve");
    const [stateSnap, loanSnap] = await Promise.all([tx.get(stateRef), tx.get(loanRef)]);
    const s = stateSnap.data(), loan = loanSnap.data();
    tx.update(loanRef, {
      status: "Approved", finalizedBy: ADMIN_UID, finalizedAt: serverTimestamp()
    });
    tx.update(stateRef, {
      pendingLoanReservedPaise: s.pendingLoanReservedPaise - loan.amountPaise,
      loanPrincipalOutstandingPaise: s.loanPrincipalOutstandingPaise + loan.amountPaise,
      lastOperationId: "loan-approve",
      lastOperationKind: "LOAN_APPROVED",
      updatedAt: serverTimestamp()
    });
  }));
  const state = (await getDoc(doc(adminDb, "fundState/main"))).data();
  assert.equal(state.pendingLoanReservedPaise, 0);
  assert.equal(state.loanPrincipalOutstandingPaise, 25000);
});


test("member registration requires a matching one-time Admin invitation and consumes it atomically", async () => {
  const applicantUid = "test-applicant-002";
  const applicantDb = env.authenticatedContext(applicantUid).firestore();
  await assertSucceeds(getDoc(doc(applicantDb, "publicInvites/A1B2C3D4E5F6")));
  const batch = writeBatch(applicantDb);
  batch.set(doc(applicantDb, "registrationRequests/AF002"), {
    memberId: "AF002", inviteCode: "A1B2C3D4E5F6", uid: applicantUid,
    name: "New Member", phone: "9000000002", status: "Pending",
    createdAt: serverTimestamp()
  });
  batch.update(doc(applicantDb, "publicInvites/A1B2C3D4E5F6"), {
    status: "Pending", usedAt: serverTimestamp()
  });
  await assertSucceeds(batch.commit());
  await assertFails(getDoc(doc(applicantDb, "publicInvites/A1B2C3D4E5F6")));
});

test("registration cannot be created without an invitation code or with a mismatched code", async () => {
  const applicantUid = "test-applicant-003";
  const applicantDb = env.authenticatedContext(applicantUid).firestore();
  await assertFails(setDoc(doc(applicantDb, "registrationRequests/AF003"), {
    memberId: "AF003", inviteCode: "FFFFFFFFFFFF", uid: applicantUid,
    name: "No Invite", phone: "9000000003", status: "Pending",
    createdAt: serverTimestamp()
  }));
});

test("registration requests and invite lists are private; a valid invite code permits only its own lookup", async () => {
  const applicantDb = env.authenticatedContext("test-applicant-004").firestore();
  await assertFails(getDoc(doc(applicantDb, "registrationRequests/AF002")));
  await assertFails(getDocs(query(collection(applicantDb, "publicInvites"), where("memberId", "==", "AF002"))));
  // Invitation lookup by exact unguessable code is intentionally allowed; listing is not.
  await assertSucceeds(getDoc(doc(applicantDb, "publicInvites/A1B2C3D4E5F6")));
});
