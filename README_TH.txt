Meow Lang Academy V9.5 (TTS FIX)
=================================
สิ่งที่แก้ไขใน V9.5:
1. แก้ Error Gemini TTS HTTP 400 ("Model tried to generate text, but it should only be used for TTS"):
   - ปรับคำสั่งส่งเข้าโมเดล gemini-2.5-flash-preview-tts เป็นรูปแบบทางการ ("Say in a ... tone: <text>")
   - เพิ่มระบบลองใหม่อัตโนมัติ (Fallback Retry) แบบอ่านตรงตัวทันทีหากโมเดลตอบ HTTP 400
   - เปลี่ยนวิธีส่ง GEMINI_API_KEY เป็น HTTP Header (x-goog-api-key) ทั้งฝั่ง Chat และ TTS รองรับคีย์แบบ AQ. และ AIza เต็มรูปแบบ
2. ขยายกล่องซับไตเติล .pingo-sub-card เป็น max-height: 44dvh ให้แสดงครบทุกบรรทัดโดยไม่โดนตัด
3. คงฟีเจอร์ V9.4 ครบทั้งหมด (Header ใสชัดกดติด, ไร้เสียง Siri 100%, เสียงไทย/อังกฤษแยกปุ่ม, ไม่มี PIN)
