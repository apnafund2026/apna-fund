APNA FUND – UPDATED PREVIEW BUILD

इस source build में पुराने APNA FUND प्रोजेक्ट और उसकी localStorage key `apnaFundDemoV2` को बनाए रखते हुए ये बदलाव जोड़े गए हैं:

1. Member Payment Request: सदस्य Savings या Loan Repayment का amount, वास्तविक transfer date, UTR और संबंधित month/Loan ID जमा कर सकता है। UTR से unique request document बनता है।
2. Admin Verification: Admin pending payment requests देखता है। बैंक स्टेटमेंट से मिलान के बाद ही Verify/Reject करता है। Verified Savings और Loan Repayment ही group ledger में जुड़ते हैं।
3. Member Loan Application: सदस्य अपना loan request भेज सकता है। Admin उसे Loans में import कर सकता है।
4. Unanimous Loan Voting: सभी active और approved members को हर pending loan पर Approve/Not Approve vote देना होगा। सभी के Approve होने पर ही Admin final approval कर सकता है। एक भी Not Approve होने पर approval रोका जाता है।
5. Agreement: Member portal में नियम दिखते हैं और सदस्य अपनी acknowledgement रिकॉर्ड कर सकता है। Admin acceptance list देख सकता है।
6. Interest / Fund Reporting: Member loan interest calculation repayment dates/splits के आधार पर की गई है। Reports में Principal Returned, Principal Outstanding, वास्तविक Interest Received, अनुमानित ब्याज और available cash estimate दिखते हैं। Monthly Ledger में Interest Income Ledger भी है।
7. External Loan: Admin 4% या 5% monthly rate चुनता है; written agreement reference जरूरी है; external loan summary members को दिखाई जाती है।
8. PWA cache version बदला गया है और Android workflow में app icons copy किए जाते हैं।

महत्वपूर्ण – अभी क्या बाकी है:
- Firestore Security Rules इस ZIP में अपडेट हैं, लेकिन Firebase project पर deploy नहीं किए गए हैं।
- Rules emulator tests जोड़े गए हैं, लेकिन इस environment में Firebase CLI / dependencies उपलब्ध न होने के कारण उन्हें execute नहीं किया जा सका।
- APK अभी build नहीं हुआ है। GitHub में source upload/push और Actions build के बाद ही नया APK artifact मिलेगा।
- Admin/Member Phone OTP अभी लागू नहीं है; मौजूदा login Firebase Email/Password (Admin) और Member ID + Password है।
- Scheduled background phone notifications अभी लागू नहीं हैं।
- Bank proof/document upload अभी लागू नहीं है; फिलहाल UTR/reference दर्ज होता है।
- Agreement acknowledgement checkbox + server record है; यह legally certified e-signature नहीं है।
- Legacy repayment entries जिनमें अलग principal/interest/date breakdown मौजूद नहीं है, उनका ऐतिहासिक interest estimate approximate रहेगा।

सुरक्षा और संचालन:
- Firebase Rules deploy करने से पहले `npm run test:rules` सफल होना चाहिए। इसके बाद ही GitHub Actions में manual Firestore Rules deployment को confirm करें।
- पहले JSON Backup डाउनलोड रखें। `apnaFundDemoV2` या Firebase `groupData/main` को delete/clear न करें।
- Firebase Admin UID वही रहना चाहिए जो `firebase-config.js` / `index.html` और `firestore.rules` में सेट है।
- वास्तविक पैसा/दस्तावेज शुरू करने से पहले multi-user tests, bank reconciliation, security review और local legal review करें।
- External lending और monthly interest rates की वैधता इस ऐप से प्रमाणित नहीं होती; स्थानीय कानून/लाइसेंस और signed agreements आवश्यक हो सकते हैं।
- `firebase-config.js` की web API key client config है; Service Account JSON/private key कभी ZIP या public repository में न डालें।
