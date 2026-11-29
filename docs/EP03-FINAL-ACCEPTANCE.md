# EP03 final acceptance register

_Status at checkpoint: **EP03 LOCAL PASS — REAL LINE ACCEPTANCE PARTIAL — CHECKPOINT**
(updated after the guarded real-LINE session; see §4)._

Evidence classes are kept separate: **OWNER** = observed by the owner on a real device;
**PROVIDER** = LINE API response recorded by FLOW; **AUTO** = automated / MariaDB tests;
**BROWSER** = Playwright Chrome/WebKit (never counted as iPhone acceptance).

## 1. Pre-conditions for the real-LINE session (Section 35)

| Condition                                               | Status                                                 |
| ------------------------------------------------------- | ------------------------------------------------------ |
| Synthetic EP02 data cleaned (quarantine) and verified   | PASS (V13; [record](EP03-DATA-CLEANUP.md))             |
| No unsafe reminder eligible                             | PASS (0 synthetic SCHEDULED rules + quarantine cutoff) |
| Local quality gates                                     | PASS ([quality gates](EP03-QUALITY-GATES.md))          |
| Outbound default DISABLED; PRODUCTION refused           | PASS (AUTO, V12)                                       |
| Dry run                                                 | PASS (AUTO, V12; plan endpoint)                        |
| Allow-list + cap + window enforced                      | PASS (AUTO)                                            |
| Emergency stop verified                                 | PASS (AUTO, BROWSER)                                   |
| LINE state before session (read-only API, 29 Nov 20:xx) | quota 300, used 0, Use webhook OFF, no rich menu       |
| LIFF endpoint `https://flow.pdabliss.com/`              | owner-confirmed 28 Nov; not readable by API            |

## 2. Real-LINE register (EP03)

| #   | Scenario                                                                      | Status                                                   | Evidence |
| --- | ----------------------------------------------------------------------------- | -------------------------------------------------------- | -------- |
| L01 | Open FLOW through LINE during the session                                     | NOT TESTED                                               |          |
| L02 | Create a synthetic EP03 appointment with a near reminder, private destination | NOT TESTED                                               |          |
| L03 | Dry run lists exactly that delivery                                           | NOT TESTED                                               |          |
| L04 | Sally Flex received on iPhone, correct template                               | NOT TESTED                                               |          |
| L05 | Provider accepted, quota before/after                                         | NOT TESTED                                               |          |
| L06 | Deep link opens the appointment                                               | NOT TESTED                                               |          |
| L07 | No duplicate after worker restart                                             | NOT TESTED                                               |          |
| L08 | Cancelled appointment suppressed (no message)                                 | NOT TESTED                                               |          |
| L09 | Paid bill suppressed (no message)                                             | NOT TESTED                                               |          |
| L10 | Pause / resume / emergency stop from the desktop admin                        | NOT TESTED                                               |          |
| L11 | Group delivery to a separate approved test group                              | DEFERRED (needs an approved test group and participants) |          |
| L12 | Rich menu six routes on iPhone                                                | DEFERRED (artwork approval + activation pending)         |          |
| L13 | Follow / unfollow events into the friend registry                             | NOT TESTED                                               |          |

## 3. Carried from EP02 (unchanged, preserved)

AUTH01 second LINE account; invitation redemption and replay; multi-user privacy; real-account
suspension, revocation and reactivation; session restoration; logout and re-login; member
colours seen by another member; whole-series editing; recurring cancellation; reversing a
paid bill to unpaid — **NOT VERIFIED on real LINE** (automated evidence exists; it is not
real-device evidence). Transferred to [EP04](EP04-HANDOVER.md).

## 4. Session record

_(filled in after the session: approvals, tunnel host, times, provider request ids are not
recorded — only statuses; quota before / after; shutdown and console restoration)_

## 5. รายการตรวจของเจ้าของระบบ (iPhone + คอมพิวเตอร์)

ใช้สถานะ: **ผ่าน (PASS) / ไม่ผ่าน (FAIL) / ยังไม่ทดสอบ (NOT TESTED) / เลื่อน (DEFERRED)** —
บันทึก “ผ่าน” เฉพาะเมื่อเห็นผลจริงเท่านั้น

| #   | ขั้นตอน                                                                                       | ผลที่คาดหวัง                                   | สถานะ |
| --- | ------------------------------------------------------------------------------------------- | ------------------------------------------- | ----- |
| 1   | เปิด FLOW ผ่าน LINE บน iPhone                                                                 | เข้าหน้า “วันนี้” ได้                             |       |
| 2   | สร้างนัดทดสอบใหม่ (ชื่อขึ้นต้น “EP03 ทดสอบ”) เวลาอีกประมาณ 15–20 นาที                                 | บันทึกได้                                      |       |
| 3   | ตั้งแจ้งเตือน “ก่อนนัด 5 นาที” หรือ “ก่อนนัด 10 นาที”                                                  | เห็นเวลาแจ้งเตือนในรายละเอียด                   |       |
| 4   | เลือกปลายทาง “แชตส่วนตัวของฉัน” (แสดงรายละเอียด)                                                 | —                                           |       |
| 5   | ที่คอมพิวเตอร์ เปิด /admin/notifications/plan                                                    | เห็นรายการนี้ 1 รายการ “ส่งได้”                  |       |
| 6   | รอเวลาแจ้งเตือน                                                                               | Sally ส่ง Flex รูปแบบที่ถูกต้องมาในแชต            |       |
| 7   | กดปุ่ม “ดูรายละเอียดใน FLOW” ในข้อความ                                                           | เปิดนัดนั้นใน FLOW (ต้องเข้าสู่ระบบ LINE)           |       |
| 8   | ดูรายละเอียดนัด                                                                                | สถานะ “LINE รับข้อความแล้ว” พร้อมเวลา           |       |
| 9   | /admin/notifications/deliveries                                                             | รายการ ACCEPTED 1 ครั้ง ไม่ซ้ำ                  |       |
| 10  | /admin/quota                                                                                | ใช้ไปเพิ่มตามจริง (ประมาณ +1 ต่อข้อความ)          |       |
| 11  | กด “หยุดชั่วคราว” แล้ว “เริ่มส่งต่อ” (ต้องยืนยัน LINE ถ้าเกิน 15 นาที)                                    | สถานะเปลี่ยน บันทึกในประวัติความปลอดภัย            |       |
| 12  | สร้างนัดทดสอบอีกรายการ แล้ว “ยกเลิกนัด” ก่อนถึงเวลา                                                 | ไม่มีข้อความ สถานะ “ยกเลิกแล้ว”                  |       |
| 13  | สร้างบิลทดสอบ แล้ว “ทำเครื่องหมายว่าชำระแล้ว” ก่อนถึงเวลา                                            | ไม่มีข้อความ สถานะ “ชำระแล้ว — ไม่ส่งแจ้งเตือน”     |       |
| 14  | (เมื่ออนุมัติภาพและเปิดใช้เมนู) แตะเมนูทั้ง 6 ปุ่ม                                                       | เปิด วันนี้ / เพิ่มนัด / ปฏิทิน / กลุ่ม / ประวัติ / ตั้งค่า |       |
| 15  | หลังจบ: LINE Developers ตั้ง LIFF Endpoint กลับเป็น https://flow.pdabliss.com/ และปิด Use webhook | ยืนยันกลับมาให้ทราบ                             |       |
