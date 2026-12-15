const {onCall, HttpsError} = require("firebase-functions/v2/https");
const {initializeApp} = require("firebase-admin/app");
const {getFirestore, FieldValue} = require("firebase-admin/firestore");
const {getAuth} = require("firebase-admin/auth");

initializeApp();
const db = getFirestore();
const ADMIN_UID = "s6K2AHjAqvdGRKhQ3ryrz2GPyAC3";

function stable(value) {
  if (value && typeof value.toMillis === "function") return {__timestamp:value.toMillis()};
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") return Object.fromEntries(
    Object.keys(value).sort().map(k => [k, stable(value[k])])
  );
  return value;
}
async function archiveCollection(backupRef, name, docs) {
  for (const d of docs) {
    const archiveDoc = backupRef.collection("records").doc(name+"__"+d.id);
    const data = {collection:name, documentId:d.id, data:d.data()};
    await archiveDoc.set(data);
    const check = await archiveDoc.get();
    if (!check.exists || JSON.stringify(stable(check.data())) !== JSON.stringify(stable(data))) {
      throw new HttpsError("data-loss", "Backup read-back verify असफल: "+name+"/"+d.id);
    }
  }
  return docs.length;
}

exports.clearTestData = onCall({region:"us-central1", timeoutSeconds:540, memory:"1GiB"}, async (request) => {
  if (!request.auth || request.auth.uid !== ADMIN_UID) {
    throw new HttpsError("permission-denied", "केवल अधिकृत APNA FUND Admin यह काम कर सकता है।");
  }
  const authTime = Number(request.auth.token.auth_time || 0);
  if (!authTime || Date.now()/1000 - authTime > 300) {
    throw new HttpsError("failed-precondition", "सुरक्षा के लिए Admin को दोबारा Login करना होगा।");
  }
  if (request.data?.confirmation !== "CLEAR_APNA_FUND_TEST_DATA") {
    throw new HttpsError("invalid-argument", "Cleanup confirmation सही नहीं है।");
  }

  const groupRef = db.doc("groupData/main");
  const groupSnap = await groupRef.get();
  const original = groupSnap.exists ? (groupSnap.data().payload || {}) : {};
  const settings = original.settings || {name:"APNA FUND", monthly:1000, dueDay:5, rate:3, lateRate:4, memberLoanMax:30000};

  const collectionNames = [
    "members", "memberAccounts", "publicInvites", "registrationRequests",
    "loanRequests", "paymentRequests", "agreementAcceptances", "groupSummary", "publicLoans"
  ];
  const snapshots = {};
  for (const name of collectionNames) snapshots[name] = await db.collection(name).get();
  const memberDocs = snapshots.members.docs.filter(d => d.data().role === "member");
  const memberUids = memberDocs.map(d => d.id);

  // Archive the complete group payload and all related Firestore records before deletion.
  const backupId = "admin_cleanup_" + Date.now();
  const backupRef = db.collection("groupBackups").doc(backupId);
  await backupRef.set({
    backupType:"APNA FUND full test-data cleanup archive",
    createdAt:FieldValue.serverTimestamp(),
    createdAtISO:new Date().toISOString(),
    adminUid:request.auth.uid,
    status:"archiving",
    preservedSettings:settings
  });
  const groupRecord = {collection:"groupData",documentId:"main",data:groupSnap.exists?groupSnap.data():null};
  const groupArchive = backupRef.collection("records").doc("groupData__main");
  await groupArchive.set(groupRecord);
  const groupArchiveCheck = await groupArchive.get();
  if (!groupArchiveCheck.exists || JSON.stringify(stable(groupArchiveCheck.data())) !== JSON.stringify(stable(groupRecord))) {
    throw new HttpsError("data-loss", "मुख्य Group Data Backup verify नहीं हुआ; कोई डेटा नहीं हटाया गया।");
  }
  let archivedCount = 1;
  for (const name of collectionNames) {
    archivedCount += await archiveCollection(backupRef, name, snapshots[name].docs);
  }
  const statusSnap = await db.collection("memberLoanStatus").get();
  archivedCount += await archiveCollection(backupRef, "memberLoanStatus", statusSnap.docs);
  for (const d of statusSnap.docs) {
    const sub = await d.ref.collection("requests").get();
    archivedCount += await archiveCollection(backupRef, "memberLoanStatus_"+d.id+"_requests", sub.docs);
  }
  await backupRef.update({status:"verified", archivedDocuments:archivedCount, verifiedAt:FieldValue.serverTimestamp()});
  const verify = await backupRef.get();
  const archivedRootRecords = await backupRef.collection("records").get();
  if (!verify.exists || verify.data().status !== "verified" || verify.data().adminUid !== request.auth.uid || archivedRootRecords.size !== archivedCount) {
    throw new HttpsError("data-loss", "Cleanup archive verify नहीं हुआ; कोई डेटा नहीं हटाया गया।");
  }

  // Authentication users are deliberately preserved by this first release.
  // Deleting accounts is a separate irreversible operation and must be handled
  // only after the Admin reviews the archived UID list in Firebase Console.
  const deletedMemberAccounts = 0;

  const deleteDocs = async (docs) => {
    for (let i=0; i<docs.length; i+=400) {
      const batch = db.batch();
      docs.slice(i,i+400).forEach(d => batch.delete(d.ref));
      await batch.commit();
    }
  };
  for (const name of collectionNames) {
    const docs = name === "members"
      ? snapshots[name].docs.filter(d => d.id !== ADMIN_UID && d.data().role === "member")
      : snapshots[name].docs;
    await deleteDocs(docs);
  }
  for (const d of statusSnap.docs) {
    const sub = await d.ref.collection("requests").get();
    await deleteDocs(sub.docs);
    await d.ref.delete();
  }

  const cleanPayload = {
    members:[], savings:[], loans:[], externalLoans:[],
    settings, audit:[], pass:original.pass || null
  };
  await groupRef.set({payload:cleanPayload, updatedAt:FieldValue.serverTimestamp()});
  const emptySummary = {
    groupName:settings.name || "APNA FUND", totalVerifiedSavings:0,
    totalLoanOutstanding:0, totalInterestEstimate:0, interestReceived:0,
    principalReturned:0, availableFundCash:0, activeMembers:0,
    updatedAt:FieldValue.serverTimestamp()
  };
  await Promise.all([
    db.doc("groupSummary/main").set(emptySummary),
    db.doc("publicLoans/main").set({externalLoans:[],loans:[],updatedAt:FieldValue.serverTimestamp()})
  ]);
  const check = await groupRef.get();
  const p = check.data()?.payload;
  if (!check.exists || !p || p.members.length || p.savings.length || p.loans.length) {
    throw new HttpsError("data-loss", "Cleanup के बाद खाली डेटा Verify नहीं हुआ। Archive सुरक्षित है।");
  }
  return {ok:true, backupId, archivedDocuments:archivedCount, deletedDocuments:collectionNames.reduce((n,k)=>n+(k==="members"?snapshots[k].docs.filter(d=>d.id!==ADMIN_UID&&d.data().role==="member").length:snapshots[k].size),0), deletedMemberAccounts, authenticationAccountsPreserved:true, payload:cleanPayload};
});
