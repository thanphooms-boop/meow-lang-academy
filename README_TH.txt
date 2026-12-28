Meow Lang Academy V9.2 PINGO CLEAN & REAL VOICE (แก้ปัญหาจอมือถือ + หน้าจอมินิมอล + เสียงคนจริงจาก Gemini TTS)
====================================================================================================
สิ่งที่ยกเครื่องใหม่ใน V9.2 PINGO CLEAN:
1. ล็อกจอมือถือ 100% ไม่ซูม ไม่โดนแถบบน/ล่างบัง:
   - viewport ล็อก maximum-scale=1.0, user-scalable=no, viewport-fit=cover + touch-action: manipulation
   - ช่อง input/textarea ทุกจุดตั้ง font-size: 16px ป้องกัน iPhone/Safari ซูมอัตโนมัติ
   - เว้นขอบบนด้วย env(safe-area-inset-top) และใช้ความสูง 100dvh เต็มจอพอดี
2. หน้าจอโหมดคุยแบบ Minimalist Pingo AI สะอาดตา:
   - เหลือเฉพาะปุ่มย้อนกลับ, ปุ่มเมนู ☰ มุมบนขวา, ตัวกลมเรืองแสงใหญ่กลางจอ, การ์ดซับไตเติล + คำอ่านไทย/แปลไทย/ปุ่มฟังช้า 0.75x, ปุ่มไมค์ใหญ่ปุ่มเดียว และช่องพิมพ์ส่งด้านล่าง
   - ย้ายตัวเลือกเปลี่ยนตัวละคร, ด่าน 60 วิ, ระดับความปากแซ่บ, โพยช่วยชีวิต, สมุดคำโดนด่า และการ์ด 9:16 เข้าไปในเมนู ☰ เรียบร้อย
3. แก้บั๊กไมค์ค้าง/กดปุ่มอื่นไม่ได้:
   - เพิ่ม Watchdog รีเซ็ตไมค์อัตโนมัติเมื่อค้างเกิน 10 วินาที ไม่ล็อกหน้าจอและกดปุ่มอื่นหรือพิมพ์ข้อความส่งได้ตลอดเวลา
4. อัปเกรดเสียงพูดเป็นเสียงคนจริงมีอารมณ์ใน api/chat.js:
   - เรียกใช้ Gemini Native Expressive TTS (gemini-2.5-flash-preview-tts) ผ่าน GEMINI_API_KEY เดิมบน Vercel แล้วส่งกลับเป็นไฟล์เสียง WAV (Base64) เล่นผ่าน Web Audio API ลื่นบน iPhone/Android (มี fallback อัตโนมัติหากยังไม่ได้ตั้งค่าคีย์บน Vercel)

วิธีอัปเดตขึ้น GitHub + Vercel:
อัปโหลด index.html, api/chat.js, sw.js, manifest.json (หรือครบทั้ง 17 ไฟล์) ลงในรีโป meow-lang-academy และตั้งค่า GEMINI_API_KEY ใน Vercel Environment Variables แล้ว Redeploy ครับ
