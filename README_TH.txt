Meow Lang Academy V9.4 (MOBILE POLISH)
======================================
สิ่งที่อัปเกรดในเวอร์ชัน V9.4:
1. แก้แถบเมนูด้านบนเบลอและกดไม่ได้บน iPhone/Android:
   - เพิ่มระยะขอบปลอดภัยด้านบน calc(env(safe-area-inset-top, 20px) + 14px)
   - ตั้งค่า position: sticky; top: 0; z-index: 1000; pointer-events: auto;
   - ลบ backdrop-filter บนแถบ Header เพื่อไม่ให้ iOS Safari ทำให้ปุ่มเบลอ และขยายพื้นที่กดทุกปุ่มขั้นต่ำ 44x44px
2. แก้กล่องข้อความใต้ตัวละครวงกลมถูกตัดบรรทัดล่าง:
   - ปรับ .pingo-sub-card เป็น height: auto; max-height: 38dvh; overflow-y: auto; -webkit-overflow-scrolling: touch;
   - แสดงครบทั้ง 4 ส่วน: คำแซวไทย, ประโยคอังกฤษ, ปุ่มฟังอังกฤษ/ช้า 0.75x, คำอ่าน และแปลไทย
3. แถบแจ้งเตือนเสียง AI กระชับ ไม่บังแถบเมนูบนและไม่บังหน้าตัวละครวงกลม พร้อมปุ่มปิด ✕
4. คงระบบไร้เสียง Siri 100%, เสียง AI แยกไทยล้วน/อังกฤษแยกปุ่ม, ช่องพิมพ์ Flexbox กว้างเต็ม, และเปิดใช้งานได้ทันทีไม่มี PIN

วิธีตั้งค่า GEMINI_API_KEY ใน Vercel (แก้ Error สีแดง):
1. ไปที่ https://aistudio.google.com/apikey แล้วกด Create API Key คัดลอกเก็บไว้
2. เข้า Vercel Dashboard -> เลือกโปรเจกต์ meow-lang-pro -> Settings -> Environment Variables
3. เพิ่ม Key: GEMINI_API_KEY และวางค่า API Key ที่ได้ใน Value -> กด Save
4. ไปที่แท็บ Deployments -> กดปุ่ม ... ที่รายการล่าสุด -> เลือก Redeploy
