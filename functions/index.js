const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { createHash } = require("node:crypto");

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


// Ledger V1: create and reserve a loan application atomically.
exports.createLedgerLoanRequest = onCall({ region: "asia-south1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Login जरूरी है।");
  const uid = request.auth.uid;
  const isAdmin = uid === ADMIN_UID;
  const amountPaise = Math.round(Number(request.data?.amount) * 100);
  const date = String(request.data?.date || "");
  const due = String(request.data?.due || "");
  const type = String(request.data?.type || "Member Loan");
  const externalName = String(request.data?.externalName || "").trim();
  const externalPhone = String(request.data?.externalPhone || "").trim();
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{4}-\d{2}-\d{2}$/.test(due) ||
      due <= date) {
    throw new HttpsError("invalid-argument", "लोन राशि और तारीख सही भरें।");
  }
  let borrowerMemberId = "";
  let borrowerUid = "";
  if (isAdmin && type.startsWith("External")) {
    if (!externalName || !/^\d{10}$/.test(externalPhone)) {
      throw new HttpsError("invalid-argument", "बाहरी व्यक्ति का नाम और 10 अंकों का मोबाइल जरूरी है।");
    }
    borrowerMemberId = "EXTERNAL";
  } else if (isAdmin) {
    borrowerMemberId = String(request.data?.borrowerMemberId || "").trim();
    if (!borrowerMemberId) throw new HttpsError("invalid-argument", "सदस्य चुनें।");
    const memberQuery = await db.collection("members")
      .where("memberId", "==", borrowerMemberId)
      .where("approved", "==", true)
      .where("role", "==", "member")
      .limit(2).get();
    if (memberQuery.size !== 1) {
      throw new HttpsError("failed-precondition", "इस Member ID का एक सक्रिय और मंजूर सदस्य रिकॉर्ड नहीं मिला।");
    }
    borrowerUid = memberQuery.docs[0].id;
  } else {
    const profileSnap = await db.doc("members/" + uid).get();
    if (!profileSnap.exists || profileSnap.data().approved !== true ||
        profileSnap.data().role !== "member") {
      throw new HttpsError("permission-denied", "मंजूर सदस्य Login जरूरी है।");
    }
    borrowerMemberId = String(profileSnap.data().memberId || "");
    borrowerUid = uid;
  }
  if (!isAdmin && type !== "Member Loan") {
    throw new HttpsError("permission-denied", "सदस्य केवल अपना Member Loan आवेदन कर सकता है।");
  }
  const startDate = new Date(date + "T00:00:00Z");
  const dueDate = new Date(due + "T00:00:00Z");
  if (!Number.isFinite(startDate.getTime()) || !Number.isFinite(dueDate.getTime()) ||
      startDate.toISOString().slice(0, 10) !== date || dueDate.toISOString().slice(0, 10) !== due) {
    throw new HttpsError("invalid-argument", "तारीख सही नहीं है।");
  }
  const months = (dueDate.getUTCFullYear() - startDate.getUTCFullYear()) * 12 +
    dueDate.getUTCMonth() - startDate.getUTCMonth();
  const anchor = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth() + months, startDate.getUTCDate()));
  const plannedMonths = months + (dueDate - anchor) / (new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth() + months + 1, startDate.getUTCDate())) - anchor);
  const rate = type.startsWith("External") || plannedMonths > 6 ? 3 : 2;

  const stateRef = db.doc("fundState/main");
  const loanRef = db.collection("ledgerLoanRequests").doc();
  return db.runTransaction(async (tx) => {
    const stateSnap = await tx.get(stateRef);
    if (!stateSnap.exists) throw new HttpsError("failed-precondition", "Ledger अभी initialize/migrate नहीं हुआ है।");
    const state = stateSnap.data();
    const verified = state.verifiedSavingsPaise;
    const outstanding = state.loanPrincipalOutstandingPaise;
    const pending = state.pendingLoanReservedPaise;
    if (![verified, outstanding, pending].every(Number.isSafeInteger) ||
        verified < 0 || outstanding < 0 || pending < 0) {
      throw new HttpsError("failed-precondition", "Fund State का हिसाब सही नहीं है।");
    }
    if (100 * (outstanding + pending + amountPaise) > 70 * verified) {
      throw new HttpsError("failed-precondition", "70% फंड सीमा के अनुसार उपलब्ध राशि पर्याप्त नहीं है।");
    }
    const memberStatusRef = borrowerUid ? db.doc("memberLoanStatus/" + borrowerUid + "/requests/" + loanRef.id) : null;
    tx.create(loanRef, {
      borrowerUid,
      borrowerMemberId,
      amountPaise,
      status: "Pending Approval",
      createdAt: FieldValue.serverTimestamp(),
      date,
      due,
      rate,
      type,
      externalName: isAdmin ? externalName : "",
      externalPhone: isAdmin ? externalPhone : ""
    });
    if (memberStatusRef) {
      tx.create(memberStatusRef, {
        loanId: loanRef.id,
        amount: amountPaise / 100,
        date,
        due,
        rate,
        status: "Pending Approval",
        createdAt: new Date().toISOString()
      });
    }
    tx.update(stateRef, {
      pendingLoanReservedPaise: pending + amountPaise,
      lastOperationId: loanRef.id,
      lastOperationKind: "LOAN_RESERVED",
      updatedAt: FieldValue.serverTimestamp()
    });
    return { ok: true, loanId: loanRef.id, rate };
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
    const borrowerUid = loanSnap.exists ? String(loanSnap.data().borrowerUid || "") : "";
    const memberStatusRef = borrowerUid ? db.doc("memberLoanStatus/" + borrowerUid + "/requests/" + loanId) : null;
    const memberStatusSnap = memberStatusRef ? await tx.get(memberStatusRef) : null;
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
    if (memberStatusRef && memberStatusSnap?.exists) {
      tx.update(memberStatusRef, {
        status: decision,
        finalizedAt: FieldValue.serverTimestamp()
      });
    }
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

exports.verifyLedgerSavings = onCall({ region: "asia-south1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Login जरूरी है।");
  if (request.auth.uid !== ADMIN_UID) throw new HttpsError("permission-denied", "केवल Admin बचत सत्यापित कर सकता है।");
  const memberId = String(request.data?.memberId || "").trim().toUpperCase();
  const month = String(request.data?.month || "");
  const date = String(request.data?.date || "");
  const utr = String(request.data?.utr || "").trim().toUpperCase();
  const amountPaise = Math.round(Number(request.data?.amount) * 100);
  if (!/^AF[A-Z0-9]{2,12}$/.test(memberId) || !/^\d{4}-\d{2}$/.test(month) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isSafeInteger(amountPaise) ||
      amountPaise <= 0 || utr.length < 6 || utr.length > 64 || !/^[A-Z0-9-]+$/.test(utr)) {
    throw new HttpsError("invalid-argument", "सदस्य, महीना, भुगतान तारीख, राशि या UTR सही नहीं है।");
  }
  const parsedDate = new Date(date + "T00:00:00Z");
  if (!Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) {
    throw new HttpsError("invalid-argument", "भुगतान तारीख सही नहीं है।");
  }
  const digest = value => createHash("sha256").update(value).digest("hex");
  const utrLockRef = db.doc("savingsUnique/utr_" + digest(utr));
  const monthLockRef = db.doc("savingsUnique/member_" + digest(memberId + "|" + month));
  const stateRef = db.doc("fundState/main");
  const entryRef = db.collection("savingsLedger").doc();
  return db.runTransaction(async (tx) => {
    const [stateSnap, utrLockSnap, monthLockSnap, groupSnap] = await Promise.all([
      tx.get(stateRef), tx.get(utrLockRef), tx.get(monthLockRef), tx.get(db.doc("groupData/main"))
    ]);
    const groupMembers = groupSnap.exists && Array.isArray(groupSnap.data()?.payload?.members)
      ? groupSnap.data().payload.members : [];
    if (!groupMembers.some(member => String(member.id || "").toUpperCase() === memberId)) {
      throw new HttpsError("not-found", "यह Member ID Admin के समूह रिकॉर्ड में नहीं मिली।");
    }
    if (!stateSnap.exists) throw new HttpsError("failed-precondition", "सुरक्षित Ledger अभी initialize नहीं हुआ है। Admin Migration Preview पूरा करें।");
    if (utrLockSnap.exists) throw new HttpsError("already-exists", "यह UTR पहले सत्यापित किया जा चुका है।");
    if (monthLockSnap.exists) throw new HttpsError("already-exists", "इस सदस्य की इस महीने की बचत पहले सत्यापित हो चुकी है।");
    const state = stateSnap.data();
    const current = state.verifiedSavingsPaise, outstanding = state.loanPrincipalOutstandingPaise, pending = state.pendingLoanReservedPaise;
    if (![current, outstanding, pending].every(Number.isSafeInteger) || current < 0 || outstanding < 0 || pending < 0) {
      throw new HttpsError("failed-precondition", "Fund State का हिसाब सही नहीं है।");
    }
    const nextVerified = current + amountPaise;
    if (!Number.isSafeInteger(nextVerified) || 100 * (outstanding + pending) > 70 * nextVerified) {
      throw new HttpsError("failed-precondition", "Fund State की 70% सीमा का हिसाब सुरक्षित नहीं है।");
    }
    tx.create(entryRef, { kind: "SAVINGS_VERIFIED", amountPaise, memberId, month, utr, paymentDate: date, createdAt: FieldValue.serverTimestamp() });
    tx.create(utrLockRef, { entryId: entryRef.id, createdAt: FieldValue.serverTimestamp() });
    tx.create(monthLockRef, { entryId: entryRef.id, createdAt: FieldValue.serverTimestamp() });
    tx.update(stateRef, { verifiedSavingsPaise: nextVerified, lastOperationId: entryRef.id, lastOperationKind: "SAVINGS_VERIFIED", updatedAt: FieldValue.serverTimestamp() });
    return { ok: true, entryId: entryRef.id, verifiedSavings: nextVerified / 100 };
  });
});

exports.recordLedgerLoanRepayment = onCall({ region: "asia-south1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Login जरूरी है।");
  if (request.auth.uid !== ADMIN_UID) throw new HttpsError("permission-denied", "केवल Admin भुगतान दर्ज कर सकता है।");
  const loanId = String(request.data?.loanId || "").trim();
  const amountPaise = Math.round(Number(request.data?.amount) * 100);
  const interestPaise = Math.round(Number(request.data?.interest) * 100);
  const principalPaise = Math.round(Number(request.data?.principal) * 100);
  const paymentDate = String(request.data?.paymentDate || "");
  const closeLoan = request.data?.closeLoan === true;
  if (!loanId || !Number.isSafeInteger(amountPaise) || amountPaise <= 0 ||
      !Number.isSafeInteger(interestPaise) || interestPaise < 0 ||
      !Number.isSafeInteger(principalPaise) || principalPaise < 0 ||
      interestPaise + principalPaise !== amountPaise ||
      !/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) {
    throw new HttpsError("invalid-argument", "भुगतान राशि का विवरण सही नहीं है।");
  }
  const loanRef = db.doc("ledgerLoanRequests/" + loanId);
  const stateRef = db.doc("fundState/main");
  const repaymentRef = db.collection("ledgerLoanRepayments").doc();
  return db.runTransaction(async tx => {
    const [stateSnap, loanSnap] = await Promise.all([tx.get(stateRef), tx.get(loanRef)]);
    if (!stateSnap.exists || !loanSnap.exists) throw new HttpsError("not-found", "Ledger Fund या Loan रिकॉर्ड नहीं मिला।");
    const state = stateSnap.data(), loan = loanSnap.data();
    if (loan.status !== "Approved") throw new HttpsError("failed-precondition", "केवल Approved Loan पर भुगतान दर्ज होगा।");
    const original = loan.amountPaise;
    const principalPaid = Number.isSafeInteger(loan.principalPaidPaise) ? loan.principalPaidPaise : 0;
    const interestPaid = Number.isSafeInteger(loan.interestPaidPaise) ? loan.interestPaidPaise : 0;
    const outstanding = original - principalPaid;
    if (!Number.isSafeInteger(original) || original <= 0 || outstanding < 0 ||
        principalPaise > outstanding ||
        !Number.isSafeInteger(state.loanPrincipalOutstandingPaise) ||
        state.loanPrincipalOutstandingPaise < principalPaise) {
      throw new HttpsError("failed-precondition", "बकाया मूलधन या Fund State का मिलान नहीं हुआ।");
    }
    const nextPrincipalPaid = principalPaid + principalPaise;
    if (closeLoan && nextPrincipalPaid !== original) {
      throw new HttpsError("failed-precondition", "पूरा मूलधन चुकाए बिना Loan बंद नहीं हो सकता।");
    }
    tx.create(repaymentRef, {
      loanId, amountPaise, interestPaise, principalPaise, paymentDate,
      recordedBy: request.auth.uid, createdAt: FieldValue.serverTimestamp()
    });
    tx.update(loanRef, {
      principalPaidPaise: nextPrincipalPaid,
      interestPaidPaise: interestPaid + interestPaise,
      status: closeLoan ? "Paid" : "Approved",
      lastRepaymentId: repaymentRef.id
    });
    tx.update(stateRef, {
      loanPrincipalOutstandingPaise: state.loanPrincipalOutstandingPaise - principalPaise,
      lastOperationId: repaymentRef.id,
      lastOperationKind: "LOAN_REPAYMENT",
      updatedAt: FieldValue.serverTimestamp()
    });
    return { ok: true, repaymentId: repaymentRef.id, principalPaidPaise: nextPrincipalPaid };
  });
});

exports.initializeCleanLedger = onCall({ region: "asia-south1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Login जरूरी है।");
  if (request.auth.uid !== ADMIN_UID) throw new HttpsError("permission-denied", "केवल Admin नया Ledger शुरू कर सकता है।");
  if (request.data?.confirm !== "START_EMPTY_LEDGER") {
    throw new HttpsError("invalid-argument", "Clean start की स्पष्ट पुष्टि जरूरी है।");
  }
  const stateRef = db.doc("fundState/main");
  const seedRef = db.doc("migrationSeed/main");
  return db.runTransaction(async tx => {
    const [stateSnap, seedSnap] = await Promise.all([tx.get(stateRef), tx.get(seedRef)]);
    if (stateSnap.exists || seedSnap.exists) {
      throw new HttpsError("already-exists", "Ledger या Migration Seed पहले से मौजूद है। Reset नहीं किया गया।");
    }
    const timestamp = FieldValue.serverTimestamp();
    tx.create(seedRef, {
      verifiedSavingsPaise: 0,
      loanPrincipalOutstandingPaise: 0,
      pendingLoanReservedPaise: 0,
      legacySavingsCount: 0,
      legacyLoanCount: 0,
      createdAt: timestamp,
      source: "clean-start-admin-confirmed"
    });
    tx.create(stateRef, {
      verifiedSavingsPaise: 0,
      loanPrincipalOutstandingPaise: 0,
      pendingLoanReservedPaise: 0,
      lastOperationId: "initial",
      lastOperationKind: "MIGRATION_SEED",
      updatedAt: timestamp
    });
    return { ok: true, verifiedSavingsPaise: 0, loanPrincipalOutstandingPaise: 0, pendingLoanReservedPaise: 0 };
  });
});
