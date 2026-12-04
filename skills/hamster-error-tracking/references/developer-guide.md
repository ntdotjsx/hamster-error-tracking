# คู่มือ Developer สำหรับ Hamster Error Tracking

## ติดตั้งและตั้งค่า

ใช้แพ็กเกจ `hamster-error-tracking` รุ่น 0.2.0 ขึ้นไปสำหรับ `title` และ `description` หากได้รับไฟล์แพ็กเกจ ให้ใช้ path จริงของไฟล์

```sh
npm install ./hamster-error-tracking-0.2.0.tgz
# หรือ
bun add ./hamster-error-tracking-0.2.0.tgz
```

ใน environment ฝั่งเซิร์ฟเวอร์ ให้ตั้ง `DISCORD_WEBHOOK_URL` เป็น URL ของ Discord Incoming Webhook และตั้ง `DISCORD_DEVELOPER_ROLE_ID` เฉพาะเมื่อจะ ping ยศ สำหรับ Vercel ให้ตั้งค่าใน Environment Variables ของ deployment ที่ต้องการใช้ และเก็บทั้งสองตัวแปรไว้ฝั่งเซิร์ฟเวอร์

## สร้าง tracker กลาง

สร้างโมดูลฝั่งเซิร์ฟเวอร์ เช่น `error-tracker.ts` แล้ว import ฟังก์ชันจากจุดที่ต้องดัก error

```ts
import { createTracker, discordWebhook } from 'hamster-error-tracking';

const webhookUrl = process.env.DISCORD_WEBHOOK_URL;
if (!webhookUrl) throw new Error('Set DISCORD_WEBHOOK_URL');

const roleId = process.env.DISCORD_DEVELOPER_ROLE_ID;

export const { captureError } = createTracker({
  service: 'checkout',
  environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? 'development',
  includeMessage: false,
  transports: [discordWebhook({
    webhookUrl,
    roleIds: roleId ? [roleId] : [],
  })],
});
```

## ดัก error และเขียนข้อความเอง

```ts
import { captureError } from './error-tracker';

try {
  await chargeOrder();
} catch (error) {
  const { eventId, deliveries } = await captureError(error, {
    title: 'Checkout | Payment failed',
    description: 'สร้างรายการชำระเงินไม่สำเร็จ ให้ตรวจ payment gateway ก่อนรัน job ซ้ำ',
    severity: 'critical',
    route: '/api/orders/[id]/pay',
    method: 'POST',
  });

  for (const delivery of deliveries) {
    if (delivery.status === 'failed') {
      console.warn('Error alert delivery failed', eventId, delivery.reason);
    }
  }

  throw error;
}
```

| ตัวเลือก | พฤติกรรม |
| --- | --- |
| `title` | หัวข้อของ Discord embed สูงสุด 256 ตัวอักษร ค่าเริ่มต้นคือชื่อ error |
| `description` | รายละเอียดที่ Developer เขียนเอง สูงสุด 2,400 ตัวอักษร ถ้าข้ามฟิลด์นี้หรือใส่ช่องว่าง จะใช้ error message เมื่อเปิด `includeMessage` |
| `severity` | ค่าเริ่มต้นคือ `error` ใช้ `critical` เมื่อต้องการ ping ยศที่กำหนดไว้ |
| `includeMessage` | ควบคุมการแนบข้อความจาก error ต้นฉบับ โดยยังใส่ `description` เองได้ |
| `includeStack` | เปิดเมื่อต้องการแนบ stack frames ต่อท้ายรายละเอียด ค่าเริ่มต้นปิด |

เขียนหัวข้อสั้น ๆ ให้รู้ว่าส่วนใดของระบบล้มเหลว ใช้รายละเอียดบอกผลกระทบและสิ่งที่ควรตรวจสอบต่อ ใช้ชื่อ route แบบ template และเก็บข้อมูลลูกค้า, credentials, request body และ webhook URL ไว้นอกข้อความแจ้งเตือน

## เลือกจุดดัก error

- **Next.js บน Vercel** ใช้ `onRequestError` ใน `instrumentation.ts` เป็นตัวดักส่วนกลาง กำหนดข้อความตาม `context.routePath` ถ้าต้องการข้อความเฉพาะงาน ให้เรียกจาก `catch` ใกล้จุดเกิดเหตุและจัดเส้นทางการรายงานให้ส่งครั้งเดียว ตัวอย่างในแพ็กเกจอยู่ที่ `examples/nextjs/instrumentation.ts`
- **Elysia บน Bun** ใช้ `onError` ส่วนกลางก่อนประกาศ routes กำหนดข้อความจากชื่อ operation หรือ route template แล้วปล่อยให้ Elysia จัดการ HTTP response ตามเดิม ตัวอย่างอยู่ที่ `examples/elysia/app.ts`
- **เฟรมเวิร์กอื่นและ background jobs** ใช้ `await captureError()` ใน server exception boundary หรือ job handler และส่ง error ต้นฉบับต่อหากระบบใช้มันตัดสินใจ retry

## ตรวจสอบก่อนใช้งาน

ส่งเหตุการณ์ระดับ `error` ในช่องทดสอบเพื่อตรวจหัวข้อ รายละเอียด และ Event ID จากนั้นทดสอบ `critical` ด้วย Role ID ของยศทดสอบที่เปิดให้ mention ได้ ตรวจว่าคนในยศได้รับการแจ้งเตือนตามการตั้งค่าของ Discord และตรวจว่าการส่ง webhook ล้มเหลวแล้วยังคง HTTP response หรือพฤติกรรม error เดิมของแอป
