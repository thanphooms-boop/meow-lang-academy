Meow Lang Academy V9.1 FAMILY PRO (ฉบับครอบครัว + Vercel /api/chat.js ปลอดภัย 100%)
==================================================================================
สิ่งใหม่ใน V9.1 FAMILY PRO:
1. เปิดปุ๊บเล่นปั๊บ (Instant & Senior-Friendly):
   - ไม่มีหน้า PIN ไม่มีหน้าล็อกอิน เปิดลิงก์เข้าหน้าหลักทันที ตัวอักษรไทยใหญ่ชัดเจน
   - เปลี่ยนชื่อผู้เรียน + สลับโปรไฟล์คนในบ้าน (cast-*.webp) ได้จากหน้าหลัก แยก Streak และสมุดจดคำโดนด่าของใครของมัน
   - ใส่ <meta name="robots" content="noindex, nofollow"> ซ่อนจาก Google Search เรียบร้อย
2. ตัวช่วยอ่าน-ฟังสำหรับคนเริ่มต้น:
   - แนบ "🗣️ คำอ่านภาษาไทย" และ "🇹🇭 แปลไทย" ใต้ทุกประโยคภาษาอังกฤษของ AI
   - เพิ่มปุ่ม "🐢 0.75x" ฟังช้าๆ ชัดๆ ข้างประโยคภาษาอังกฤษทุกประโยค
3. ระบบเสียงและไมค์มือถือเสถียรสุดๆ (S25 Ultra & iPhone/Safari):
   - ปุ่มไมค์ไฮบริด: แตะเพื่อพูด หรือ กดค้างเพื่อพูดแล้วปล่อยส่ง (Push-to-Talk กันเสียงทีวี/เสียงคนในบ้านแทรก) + แถบคลื่นระดับเสียงไมค์สด
   - ปลดล็อก AudioContext & SpeechSynthesis อัตโนมัติเมื่อแตะจอครั้งแรกบน iPhone/iPad
   - การ์ดสรุปผล 9:16 ใส่โลโก้ icon-192.png + ชื่อแอป Meow Lang Academy ด้านล่าง เอาไว้ส่งอวดในแชตกลุ่ม LINE ครอบครัว
4. ซ่อน API Key หลังบ้านด้วย Vercel Serverless Function (api/chat.js):
   - อัปโหลดโฟลเดอร์ api/chat.js ขึ้น GitHub แล้วตั้งค่า Environment Variable ชื่อ GEMINI_API_KEY บน Vercel Dashboard
   - คนในครอบครัวเปิดลิงก์ใช้งาน AI คุยได้ทุกเรื่องทันทีโดยไม่ต้องกรอกคีย์เอง!

วิธีอัปเดตขึ้น GitHub + Vercel:
1. อัปโหลดไฟล์ทั้งหมด 17 ไฟล์ (รวมโฟลเดอร์ api/chat.js) ลงในรีโป meow-lang-academy
2. เข้า Vercel Dashboard -> Project Settings -> Environment Variables -> เพิ่ม GEMINI_API_KEY = <คีย์ของคุณ> แล้ว Redeploy 1 ครั้งครับ
