Meow Lang Academy V6.2 Final (9 ไฟล์ครบชุด)
===========================================
วิธีอัปเดตขึ้นเว็บเดิม (https://meow-lang-pro.vercel.app):
1. แตกไฟล์ ZIP นี้ แล้วอัปโหลด "ทั้ง 9 ไฟล์ด้านใน" ทับลงใน GitHub Repo: meow-lang-academy
   (index.html, manifest.json, sw.js, favicon.png, icon-192.png, icon-512.png, track-everyday.webp, track-account.webp, README_TH.txt)
2. กด Commit changes
3. รอ Vercel Deploy อัตโนมัติประมาณ 10-20 วินาที แล้วกดรีเฟรช (Ctrl+Shift+R บนคอม)

สิ่งที่แก้ใน V6.2:
- ใส่โลโก้น้องแมวเป็น Favicon บนแท็บเบราว์เซอร์ (แทนลูกโลกสีเทา) และแก้ชื่อแท็บเป็น Meow Lang Academy
- เพิ่มปุ่ม "⇄ สลับคอร์ส" บนแถบด้านบน + กดที่โลโก้/ชื่อคอร์สกลับหน้าเลือกบัญชี-ทั่วไปได้ใน 1 คลิก + จัดแถบบนให้อยู่ตรงกลางพอดีบนจอคอม
- แก้บั๊กเกม "จับคู่คำศัพท์แข่งเวลา 60 วินาที" (m.matched -> m.board.matched) ทำให้กดเริ่มเกมแล้วเล่นจับคู่ได้จริงทันที พร้อมแถบเวลานับถอยหลังและปุ่มหยุดเกม
