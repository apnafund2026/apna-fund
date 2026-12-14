import { before, after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds
} from "@firebase/rules-unit-testing";
import {
  doc, setDoc, getDoc, updateDoc, serverTimestamp
} from "firebase/firestore";
import fs from "node:fs";

const PROJECT_ID = "demo-apna-fund";
const ADMIN_UID = "s6K2AHjAqvdGRKhQ3ryrz2GPyAC3";
const MEMBER_UID = "member-uid-001";
const OTHER_UID = "member-uid-002";
let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: fs.readFileSync("firestore.rules", "utf8") }
  });
});

after(async () => { await env.cleanup(); });

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, "members", MEMBER_UID), {
      memberId: "AF001", name: "Member One", phone: "9000000001",
      approved: true, role: "member"
    });
    await setDoc(doc(db, "members", OTHER_UID), {
      memberId: "AF002", name: "Member Two", phone: "9000000002",
      approved: true, role: "member"
    });
  });
});

test("member can submit own Savings payment; another member cannot read it", async () => {
  const db = env.authenticatedContext(MEMBER_UID).firestore();
  const payment = {
    memberUid: MEMBER_UID, memberId: "AF001", type: "Savings",
    amount: 1000, date: "2026-12-05", utr: "ABCD12345678", mode: "Bank Transfer",
    month: "2026-12", loanId: "", status: "Pending",
    createdAt: serverTimestamp()
  };
  await assertSucceeds(setDoc(doc(db, "paymentRequests", "utr_ABCD12345678"), payment));
  await assertSucceeds(getDoc(doc(db, "paymentRequests", "utr_ABCD12345678")));
  const otherDb = env.authenticatedContext(OTHER_UID).firestore();
  await assertFails(getDoc(doc(otherDb, "paymentRequests", "utr_ABCD12345678")));
});

test("member cannot verify or alter a submitted payment", async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), "paymentRequests", "utr_ABCD12345678"), {
      memberUid: MEMBER_UID, memberId: "AF001", type: "Savings",
      amount: 1000, date: "2026-12-05", utr: "ABCD12345678", mode: "Bank Transfer",
      month: "2026-12", loanId: "", status: "Pending",
      createdAt: new Date()
    });
  });
  const db = env.authenticatedContext(MEMBER_UID).firestore();
  await assertFails(updateDoc(doc(db, "paymentRequests", "utr_ABCD12345678"), {
    status: "Verified", verifiedBy: MEMBER_UID, verifiedAt: serverTimestamp()
  }));
});

test("member can record own agreement acceptance only", async () => {
  const db = env.authenticatedContext(MEMBER_UID).firestore();
  await assertSucceeds(setDoc(doc(db, "agreementAcceptances", MEMBER_UID), {
    uid: MEMBER_UID, memberId: "AF001", version: "2026-12-07-v1",
    accepted: true, acceptedAt: serverTimestamp()
  }));
  const otherDb = env.authenticatedContext(OTHER_UID).firestore();
  await assertFails(setDoc(doc(otherDb, "agreementAcceptances", MEMBER_UID), {
    uid: MEMBER_UID, memberId: "AF001", version: "2026-12-07-v1",
    accepted: true, acceptedAt: serverTimestamp()
  }));
});

test("member can submit and read only their own loan application; voting is disabled", async () => {
  const loanId = "mreq_1765000000000";
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), "loanRequests", "mreq_1765000000001"), {
      loanId: "mreq_1765000000001", borrowerUid: OTHER_UID,
      borrowerMemberId: "AF002", amount: 3000, rate: 3,
      due: "2027-06-07", purpose: "Private purpose",
      status: "Pending Approval"
    });
  });
  const db = env.authenticatedContext(MEMBER_UID).firestore();
  await assertSucceeds(setDoc(doc(db, "loanRequests", loanId), {
    loanId, borrowerUid: MEMBER_UID, borrowerMemberId: "AF001",
    amount: 5000, rate: 3, date: "2026-12-07", due: "2027-06-07",
    purpose: "Emergency", status: "Pending Approval",
    createdAt: serverTimestamp()
  }));
  await assertSucceeds(getDoc(doc(db, "loanRequests", loanId)));
  await assertFails(getDoc(doc(db, "loanRequests", "mreq_1765000000001")));
  await assertFails(setDoc(doc(db, "loanVotes", loanId, "votes", MEMBER_UID), {
    loanId, uid: MEMBER_UID, memberId: "AF001",
    vote: "Approve", votedAt: serverTimestamp()
  }));
});

test("non-admin cannot access the private group master record", async () => {
  const db = env.authenticatedContext(MEMBER_UID).firestore();
  await assertFails(getDoc(doc(db, "groupData", "main")));
});

test("Admin can finalize a pending loan request", async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), "loanRequests", "mreq_1765000000000"), {
      loanId: "mreq_1765000000000", borrowerUid: MEMBER_UID,
      borrowerMemberId: "AF001", amount: 5000, rate: 3,
      due: "2027-06-07", status: "Pending Approval"
    });
  });
  const db = env.authenticatedContext(ADMIN_UID).firestore();
  await assertSucceeds(updateDoc(doc(db, "loanRequests", "mreq_1765000000000"), {
    status: "Approved", finalizedBy: ADMIN_UID, finalizedAt: serverTimestamp()
  }));
});

test("only Admin can create and read immutable local conflict backups", async () => {
  const adminDb = env.authenticatedContext(ADMIN_UID).firestore();
  const backup = {
    backupType: "APNA FUND local data before Cloud restore",
    adminUid: ADMIN_UID,
    payload: { members: [{ id: "AF001" }], savings: [], loans: [] },
    createdAtISO: "2026-12-14T10:00:00.000Z",
    createdAt: serverTimestamp()
  };
  await assertSucceeds(setDoc(doc(adminDb, "groupBackups", "local_test_001"), backup));
  await assertSucceeds(getDoc(doc(adminDb, "groupBackups", "local_test_001")));
  await assertFails(updateDoc(doc(adminDb, "groupBackups", "local_test_001"), {
    payload: { members: [], savings: [], loans: [] }
  }));
  const memberDb = env.authenticatedContext(MEMBER_UID).firestore();
  await assertFails(getDoc(doc(memberDb, "groupBackups", "local_test_001")));
  await assertFails(setDoc(doc(memberDb, "groupBackups", "local_member_001"), backup));
});
