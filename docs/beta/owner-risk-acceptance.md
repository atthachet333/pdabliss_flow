# Internal beta — owner risk acceptance (NOT YET GIVEN)

This statement is prepared for the owner. It has **not** been accepted. Production delivery stays
EMERGENCY_STOP until the owner sends it (or declines) explicitly, before the first resume.

To accept, the owner replies with the sentence in **bold** at the end (Thai or English).

## Conditions (from the Codex re-audit `docs/EP05-CODEX-INDEPENDENT-REAUDIT.md` §12)

| #   | Condition                                                                                                                                                                                                               | ภาษาไทย                                                                                                      |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 1   | **No offsite backup.** Encrypted backups and their key are on the same server; disk failure, theft or ransomware could lose the database and every backup. No full-server rebuild rehearsal, no measured recovery time. | ยังไม่มีสำรองข้อมูลนอกเครื่อง ข้อมูลสำรองและกุญแจเข้ารหัสอยู่บนเซิร์ฟเวอร์เดียวกัน ถ้าเครื่องเสีย/ถูกขโมย/ถูกเรียกค่าไถ่ อาจเสียข้อมูลทั้งหมด |
| 2   | **Local-only alerts.** Monitor alerts appear in the Owner Console, `ALERTS.log` and the Windows event log only; no LINE/e-mail alert. If the server or database is down, only the server sees the evidence.             | การแจ้งเตือนความผิดปกติอยู่ในหน้าผู้ดูแลและบนเครื่องเซิร์ฟเวอร์เท่านั้น ไม่มีข้อความแจ้งเตือนทาง LINE                               |
| 3   | **Named daily reviewer.** One named person checks the Owner Console monitor card, delivery review filter and quota once a day for the 7 days (owner guide §5).                                                          | ต้องมีผู้ตรวจประจำวัน 1 คน (ระบุชื่อ) ดูหน้าผู้ดูแลวันละครั้งตลอด 7 วัน                                                       |
| 4   | **REAUD-001.** An automatic emergency stop can, after a rare database error, exist without its audit entry. Any stop without a matching entry in บันทึกความปลอดภัย is treated as an incident and reviewed before resume.   | การหยุดฉุกเฉินอัตโนมัติอาจไม่มีบันทึกในกรณีฐานข้อมูลผิดพลาด — ถ้าพบการหยุดที่ไม่มีบันทึก ต้องตรวจก่อนเริ่มส่งใหม่                        |
| 5   | **REAUD-002.** Optional owner LINE alerts stay **disabled** (their message cap and delivery tracking are not yet correct).                                                                                              | การแจ้งเตือนเจ้าของระบบทาง LINE ปิดไว้จนกว่าจะแก้ไข                                                                 |
| 6   | **No group sending.** Reminders go only to participants' private chats with Sally.                                                                                                                                      | ไม่มีการส่งเข้ากลุ่ม LINE                                                                                          |
| 7   | **Not the sole reminder.** Participants keep their usual calendar for critical appointments; start with non-sensitive, non-critical data.                                                                               | นัดสำคัญต้องไม่พึ่ง FLOW อย่างเดียว เริ่มด้วยข้อมูลที่ไม่อ่อนไหว                                                              |
| 8   | **No real reboot test.** Worker reboot recovery is configured (PM2 saved list + existing SYSTEM boot task) and verified by a worker-only restart, but the shared server has not been rebooted to prove it.              | ยังไม่ได้ทดสอบรีบูตเครื่องจริง (ทดสอบเฉพาะการรีสตาร์ต worker)                                                          |
| 9   | **Manual LINE OA broadcasts** during the beta can look like unexplained quota use and stop sending automatically (discrepancy ≥ 3).                                                                                     | ห้าม/ประสานก่อนส่งข้อความประกาศจาก LINE OA Manager ระหว่าง beta                                                   |

## Acceptance sentence

**English:** "I accept the internal beta risks 1–9 in docs/beta/owner-risk-acceptance.md. Daily
reviewer: <name>."

**ไทย:** "ข้าพเจ้ายอมรับความเสี่ยงข้อ 1–9 ของ internal beta ตามเอกสาร owner-risk-acceptance.md
ผู้ตรวจประจำวัน: <ชื่อ>"
