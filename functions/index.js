const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");

initializeApp();
const db = getFirestore();
const ADMIN_UID = "s6K2AHjAqvdGRKhQ3ryrz2GPyAC3";

exports.finalizeLoan = onCall({ region: "asia-south1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Login जरूरी है।");
  if (!ADMIN_UID || request.auth.uid !== ADMIN_UID) {
    throw new HttpsError("permission-denied", "केवल अधिकृत Admin अंतिम निर्णय दे सकता है।");
  }

  const loanId = String(request.data?.loanId || "").trim();
  const decision = String(request.data?.decision || "");
  if (!loanId || !["Approved", "Not Approved"].includes(decision)) {
    throw new HttpsError("invalid-argument", "लोन ID या निर्णय गलत है।");
  }

  const loanRef = db.doc("loanRequests/" + loanId);
  const groupRef = db.doc("groupData/main");

  return db.runTransaction(async (tx) => {
    const loanSnap = await tx.get(loanRef);
    const groupSnap = await tx.get(groupRef);
    const profilesSnap = await tx.get(db.collection("members"));
    const loanRequestsSnap = await tx.get(db.collection("loanRequests"));

    if (!loanSnap.exists) throw new HttpsError("not-found", "लोन आवेदन नहीं मिला।");
    if (!groupSnap.exists || !groupSnap.data()?.payload) {
      throw new HttpsError("failed-precondition", "समूह का Cloud हिसाब उपलब्ध नहीं है।");
    }

    const loan = loanSnap.data();
    if (loan.status !== "Pending Approval") {
      throw new HttpsError("failed-precondition", "यह आवेदन पहले ही तय हो चुका है।");
    }

    // Legacy loanRequests are not part of Ledger V1. Do not approve them here:
    // approval must use finalizeLedgerLoan so the reservation and fund state move atomically.
    if (decision === "Approved") {
      throw new HttpsError(
        "failed-precondition",
        "पुराने Loan रिकॉर्ड से मंजूरी बंद है। पहले आवेदन को Ledger V1 में दर्ज करें; फिर Admin सुरक्षित Ledger मंजूरी दे सकता है।"
      );
    }

    let borrowerStatusRef = null;
    let borrowerStatusSnap = null;
    if (loan.borrowerUid) {
      borrowerStatusRef = db.doc(
        "memberLoanStatus/" + loan.borrowerUid + "/requests/" + loanId
      );
      borrowerStatusSnap = await tx.get(borrowerStatusRef);
    }

    tx.update(loanRef, {
      status: decision,
      finalizedAt: FieldValue.serverTimestamp(),
      finalizedBy: request.auth.uid
    });
    if (borrowerStatusSnap?.exists) {
      tx.update(borrowerStatusRef, {
        status: decision,
        finalizedAt: FieldValue.serverTimestamp()
      });
    }

    return { ok: true, status: decision };
  });
});


// Ledger V1: Admin-only final decision. The request status and aggregate fund
// state are changed in the same server transaction; the callable never trusts
// a client-calculated lending limit.
exports.finalizeLedgerLoan = onCall({ region: "asia-south1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Login जरूरी है।");
  if (request.auth.uid !== ADMIN_UID) {
    throw new HttpsError("permission-denied", "केवल Admin लोन का अंतिम निर्णय दे सकता है।");
  }

  const loanId = String(request.data?.loanId || "").trim();
  const decision = String(request.data?.decision || "");
  if (!loanId || !["Approved", "Not Approved"].includes(decision)) {
    throw new HttpsError("invalid-argument", "लोन ID या निर्णय गलत है।");
  }

  const stateRef = db.doc("fundState/main");
  const loanRef = db.doc("ledgerLoanRequests/" + loanId);

  return db.runTransaction(async (tx) => {
    const [stateSnap, loanSnap] = await Promise.all([tx.get(stateRef), tx.get(loanRef)]);
    if (!stateSnap.exists) {
      throw new HttpsError("failed-precondition", "Ledger अभी initialize/migrate नहीं हुआ है।");
    }
    if (!loanSnap.exists) throw new HttpsError("not-found", "Ledger Loan आवेदन नहीं मिला।");

    const state = stateSnap.data();
    const loan = loanSnap.data();
    if (loan.status !== "Pending Approval") {
      throw new HttpsError("failed-precondition", "यह आवेदन पहले ही तय हो चुका है।");
    }
    const amount = loan.amountPaise;
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new HttpsError("failed-precondition", "लोन राशि का Ledger रिकॉर्ड गलत है।");
    }
    if (!Number.isSafeInteger(state.pendingLoanReservedPaise) ||
        !Number.isSafeInteger(state.loanPrincipalOutstandingPaise) ||
        !Number.isSafeInteger(state.verifiedSavingsPaise) ||
        state.pendingLoanReservedPaise < amount) {
      throw new HttpsError("failed-precondition", "Fund State में Pending Reserve का मिलान नहीं हुआ।");
    }

    const nextPending = state.pendingLoanReservedPaise - amount;
    const nextOutstanding = state.loanPrincipalOutstandingPaise +
      (decision === "Approved" ? amount : 0);
    if (100 * (nextOutstanding + nextPending) > 70 * state.verifiedSavingsPaise) {
      throw new HttpsError("failed-precondition", "70% फंड सीमा पार हो रही है।");
    }

    tx.update(loanRef, {
      status: decision,
      finalizedAt: FieldValue.serverTimestamp(),
      finalizedBy: request.auth.uid
    });
    tx.update(stateRef, {
      pendingLoanReservedPaise: nextPending,
      loanPrincipalOutstandingPaise: nextOutstanding,
      lastOperationId: loanId,
      lastOperationKind: decision === "Approved" ? "LOAN_APPROVED" : "LOAN_REJECTED",
      updatedAt: FieldValue.serverTimestamp()
    });

    return { ok: true, status: decision };
  });
});
