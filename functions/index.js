const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");

initializeApp();
const db = getFirestore();
const ADMIN_UID = process.env.ADMIN_UID;

exports.finalizeLoan = onCall({ region: "asia-south1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Login जरूरी है।");
  if (!ADMIN_UID || request.auth.uid !== ADMIN_UID) {
    throw new HttpsError("permission-denied", "केवल अधिकृत Admin अंतिम निर्णय दे सकता है।");
  }
  const loanId = String(request.data?.loanId || "");
  const decision = String(request.data?.decision || "");
  if (!loanId || !["Approved", "Not Approved"].includes(decision)) {
    throw new HttpsError("invalid-argument", "लोन ID या निर्णय गलत है।");
  }
  const loanRef = db.doc("loanRequests/" + loanId);
  const groupRef = db.doc("groupData/main");
  return db.runTransaction(async (tx) => {
    const [loanSnap, groupSnap] = await Promise.all([tx.get(loanRef), tx.get(groupRef)]);
    if (!loanSnap.exists) throw new HttpsError("not-found", "लोन आवेदन नहीं मिला।");
    if (!groupSnap.exists || !groupSnap.data()?.payload) throw new HttpsError("failed-precondition", "समूह का Cloud हिसाब उपलब्ध नहीं है।");
    const loan = loanSnap.data();
    if (loan.status !== "Pending Approval") throw new HttpsError("failed-precondition", "यह आवेदन पहले ही तय हो चुका है।");
    const payload = groupSnap.data().payload;
    const activeMembers = (payload.members || []).filter(m => (m.status || "Active") === "Active");
    const eligible = activeMembers.filter(m => loan.borrowerMemberId === "EXTERNAL" || m.id !== loan.borrowerMemberId);
    if (!eligible.length) throw new HttpsError("failed-precondition", "वोट देने योग्य सक्रिय सदस्य नहीं मिले।");
    const memberProfilesQuery = db.collection("members");
    const voteRefs = eligible.map(m => db.doc("loanVotes/" + loanId + "_" + m.id));
    const [memberProfilesSnap, voteSnaps] = await Promise.all([
      tx.get(memberProfilesQuery),
      Promise.all(voteRefs.map(ref => tx.get(ref)))
    ]);
    const approvedMemberIds = new Set(memberProfilesSnap.docs
      .filter(d => d.data().approved === true && d.data().role === "member")
      .map(d => d.data().memberId));
    const unapproved = eligible.filter(m => !approvedMemberIds.has(m.id));
    if (unapproved.length) throw new HttpsError("failed-precondition",
      "इन सक्रिय सदस्यों का Member Login/Admin approval पूरा नहीं है: " + unapproved.map(m => m.id).join(", "));
    const choices = voteSnaps.map(s => s.exists ? s.data().choice : "");
    if (choices.includes("Not approve")) {
      if (decision !== "Not Approved") throw new HttpsError("failed-precondition", "कम-से-कम एक सदस्य ने मना किया है; लोन मंजूर नहीं हो सकता।");
    } else if (decision === "Approved" && choices.some(v => v !== "Approve")) {
      throw new HttpsError("failed-precondition", "उधार लेने वाले को छोड़कर सभी सक्रिय सदस्यों की Approve जरूरी है।");
    }
    if (decision === "Approved") {
      const verifiedSavings = (payload.savings || []).filter(x => x.status === "Verified")
        .reduce((sum, x) => sum + Number(x.amount || 0), 0);
      const cap = verifiedSavings * 0.70;
      const loans = payload.loans || [];
      const outstanding = loans.filter(x => ["Approved", "Paid"].includes(x.status))
        .reduce((sum, x) => sum + Math.max(0, Number(x.amount || 0) - Number(x.principalPaid ?? x.paid ?? 0)), 0);
      const pending = loans.filter(x => x.status === "Pending Approval" && String(x.id) !== loanId)
        .reduce((sum, x) => sum + Number(x.amount || 0), 0);
      if (Number(loan.amount || 0) + outstanding + pending > cap) {
        throw new HttpsError("failed-precondition", "70% फंड सीमा पार हो रही है।");
      }
    }
    tx.update(loanRef, { status: decision, finalizedAt: FieldValue.serverTimestamp(), finalizedBy: request.auth.uid });
    return { ok: true, status: decision };
  });
});