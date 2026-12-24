# اختبارات المزامنة على محاكي Firebase المحلي

تعمل على محاكي Firestore وAuth المحليين فقط (127.0.0.1)، ببيانات وهمية، ولا تتصل بمشروع الإنتاج.

## التجهيز (مرة واحدة)
في مجلد خارج المستودع (مثلاً /home/claude/emu): `npm i firebase@12.18.0 esbuild firebase-tools@14`
ثم: `npx esbuild <repo>/tests/sync-emulator/shim/all.js --bundle --format=esm --outfile=shim/fb-all.js`
(المحاكي لا يدعم قاعدة البيانات المسماة me-central1، فالـshim يستخدم الافتراضية في الاختبار فقط.)
تشغيل المحاكي: `npx firebase emulators:start --only firestore,auth --project demo-p0test`
(تحميل ملف المحاكي يحتاج السماح بالمضيف storage.googleapis.com.)

## التشغيل
- `node sync-scenarios.js` : 8 سيناريوهات (رفع، استقبال، حذف، بلا إنترنت، تعارض، ساعة جهاز خاطئة)
- `node positions-and-oversize.js` : المراكز المفتوحة، وصفقة تتجاوز 1 ميغابايت
- `node full-storage-sync.js normal|full` : المزامنة والقراءات الفعلية بعد إعادة الفتح، مع تخزين عادي ومع تخزين ممتلئ تماماً (يستغرق نحو 4 دقائق لكل وضع)
(المسارات في السكربتات تفترض /home/claude/emu و/home/claude/mr-mahmood-app؛ عدّلها حسب بيئتك.)

## ملاحظات
- قواعد الأمان في المحاكي مفتوحة، فلا تختبر قواعدك الحقيقية.
- اختبار البيانات بحجمها الحقيقي (19 ميغابايت) يحتاج ملف تصدير حقيقياً ولم يُدرج هنا حفاظاً على الخصوصية.
