Meow Lang Academy — V9.3 ZERO-SIRI & FIXED LAYOUT
==================================================
อัปเกรดแก้ปัญหาการใช้งานจริงครบทั้ง 3 จุด:
1. แก้ Layout ช่องพิมพ์ด้านล่างโดนปุ่ม "ส่ง" เบียด:
   - ลบ class .btn-primary (width: 100%) ออกจากปุ่มส่ง
   - จัด Flexbox ใหม่: input ใช้ flex: 1; min-width: 0; height: 48px; font-size: 16px; ปุ่มส่งและไมค์ใช้ flex-shrink: 0; width: auto; padding: 0 20px; พร้อม z-index: 999; pointer-events: auto;
2. ลบเสียง Siri (window.speechSynthesis) ทิ้งถาวร 100%:
   - ไม่มีโค้ดเรียก window.speechSynthesis หรือ SpeechSynthesisUtterance เหลืออยู่ใน index.html
   - เล่นเสียง AI คุณภาพสูงจาก api/chat.js (Base64 WAV/MP3) ผ่านแท็ก <audio> เท่านั้น
   - หากเรียก API เสียงไม่สำเร็จ จะแสดงแถบแจ้งเตือน Error ชัดเจนบนหน้าจอแทนการแอบสลับไปใช้เสียง Siri
3. แก้บั๊กมีเสียงภาษาอังกฤษพูดต่อท้ายประโยคไทย:
   - api/chat.js แยก JSON ชัดเจนเป็น speechText (ภาษาไทยล้วนสำหรับสังเคราะห์เสียงพูดเท่านั้น) และ displayText + englishExample (แสดงบนหน้าจอเท่านั้น)
   - เพิ่มปุ่มลำโพงแยกต่างหาก (🔊 ฟังประโยคอังกฤษ และ 🐢 ฟังช้า 0.75x) สำหรับกดฟังประโยคภาษาอังกฤษเมื่อต้องการ

วิธีอัปเดตขึ้น Vercel:
1. อัปโหลดไฟล์ index.html, api/chat.js, sw.js (หรือทั้ง 17 ไฟล์) ทับใน GitHub repo meow-lang-academy
2. ตรวจสอบว่าตั้งค่า GEMINI_API_KEY ใน Vercel > Settings > Environment Variables เรียบร้อยแล้ว
3. กด Redeploy ใน Vercel
