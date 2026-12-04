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

    const activeMembers = (groupSnap.data().payload.members || [])
      .filter(m => (m.status || "Active") === "Active");
    const eligible = activeMembers.filter(m =>
      m.id !== loan.borrowerMemberId && m.id !== "EXTERNAL"
    );

    if (!eligible.length) {
      throw new HttpsError("failed-precondition", "वोट देने योग्य सक्रिय सदस्य नहीं मिले।");
    }
    // APNA FUND member-loan rule: one borrower + exactly nine eligible voters.
    if (loan.borrowerMemberId !== "EXTERNAL" && eligible.length !== 9) {
      throw new HttpsError(
        "failed-precondition",
        "इस Member Loan के लिए 9 सक्रिय और मंजूर वोटर जरूरी हैं। अभी योग्य वोटर: " + eligible.length +
        ". पहले सभी 10 सदस्यों की Active सूची और Member Login approval पूरा करें।"
      );
    }

    const profileByMemberId = new Map();
    for (const profileDoc of profilesSnap.docs) {
      const profile = profileDoc.data();
      if (profile.approved === true && profile.role === "member" && profile.memberId) {
        if (profileByMemberId.has(profile.memberId)) {
          throw new HttpsError("failed-precondition", "एक Member ID से एक से अधिक Login जुड़े हैं: " + profile.memberId);
        }
        profileByMemberId.set(profile.memberId, profileDoc.id);
      }
    }

    const missingProfiles = eligible.filter(m => !profileByMemberId.has(m.id));
    if (missingProfiles.length) {
      throw new HttpsError("failed-precondition",
        "इन सक्रिय सदस्यों का Member Login/Admin approval पूरा नहीं है: " +
        missingProfiles.map(m => m.id).join(", "));
    }

    const voteRefs = eligible.map(m =>
      db.doc("loanRequests/" + loanId + "/votes/" + profileByMemberId.get(m.id))
    );
    const voteSnaps = await Promise.all(voteRefs.map(ref => tx.get(ref)));
    const choices = voteSnaps.map(s => s.exists ? s.data().choice : "");

    if (choices.includes("Reject") && decision === "Approved") {
      throw new HttpsError("failed-precondition", "कम-से-कम एक सदस्य ने Reject किया है; लोन मंजूर नहीं हो सकता।");
    }
    if (decision === "Approved" && choices.some(choice => choice !== "Approve")) {
      throw new HttpsError("failed-precondition", "उधार लेने वाले को छोड़कर सभी सक्रिय सदस्यों की Approve जरूरी है।");
    }

    if (decision === "Approved") {
      const payload = groupSnap.data().payload;
      const verifiedSavings = (payload.savings || [])
        .filter(x => x.status === "Verified")
        .reduce((sum, x) => sum + Number(x.amount || 0), 0);
      const cap = verifiedSavings * 0.70;
      const loans = payload.loans || [];
      const outstanding = loans
        .filter(x => ["Approved", "Paid"].includes(x.status))
        .reduce((sum, x) => sum + Math.max(0,
          Number(x.amount || 0) - Number(x.principalPaid ?? x.paid ?? 0)), 0);
      // Count pending requests from Firestore and legacy payload once per loan ID.
      const pendingById = new Map();
      for (const item of loans.filter(x => x.status === "Pending Approval")) {
        const id = String(item.id ?? item.loanId ?? "");
        if (id && id !== loanId) pendingById.set(id, Number(item.amount || 0));
      }
      for (const snap of loanRequestsSnap.docs) {
        const item = snap.data();
        if (snap.id !== loanId && item.status === "Pending Approval") {
          pendingById.set(snap.id, Number(item.amount || 0));
        }
      }
      const pending = [...pendingById.values()].reduce((sum, amount) => sum + amount, 0);

      if (Number(loan.amount || 0) + outstanding + pending > cap) {
        throw new HttpsError("failed-precondition", "70% फंड सीमा पार हो रही है।");
      }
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
