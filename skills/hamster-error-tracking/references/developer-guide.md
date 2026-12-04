# คู่มือ Developer สำหรับ Hamster Error Tracking

## ติดตั้งและตั้งค่า

ใช้แพ็กเกจ `hamster-error-tracking` รุ่น 0.5.0 ขึ้นไปสำหรับ Discord embed ที่รวมสถานะ บล็อก Diagnostics และ GIF ไว้ในการ์ดเดียว หากได้รับไฟล์แพ็กเกจ ให้ใช้ path จริงของไฟล์

```sh
npm install ./hamster-error-tracking-0.5.0.tgz
# หรือ
bun add ./hamster-error-tracking-0.5.0.tgz
```

ใน environment ฝั่งเซิร์ฟเวอร์ ให้ตั้ง `DISCORD_WEBHOOK_URL` เป็น URL ของ Discord Incoming Webhook และตั้ง `DISCORD_DEVELOPER_ROLE_ID` เฉพาะเมื่อจะ ping ยศ สำหรับ Vercel ให้ตั้งค่าใน Environment Variables ของ deployment ที่ต้องการใช้ และเก็บทั้งสองตัวแปรไว้ฝั่งเซิร์ฟเวอร์

ดูตัวอย่างไฟล์ env และขั้นตอนตั้งค่ารายเฟรมเวิร์กได้ใน [README ของแพ็กเกจ](../../../README.md#set-up-discord-and-environment-variables)

## สร้าง tracker กลาง

เรียก `init()` ครั้งเดียวตอนเซิร์ฟเวอร์เริ่มทำงาน แพ็กเกจจะอ่านค่า Webhook และ Role ID จาก environment ให้

```ts
import { init } from 'hamster-error-tracking';

init({
  service: 'checkout',
  includeMessage: false,
});
```

ถ้าตั้งแค่ `DISCORD_WEBHOOK_URL` ก็เรียก `init()` ได้ ค่า environment มาจาก `VERCEL_ENV` หรือ `NODE_ENV` และชื่อบริการมาจาก `HAMSTER_SERVICE_NAME` หรือชื่อแพ็กเกจของแอป หากไม่มีช่องทางส่ง หรือเรียก `init({ enabled: false })` ฟังก์ชันจับ error จะคืน `undefined`

## ดัก error และเขียนข้อความเอง

```ts
import { captureException } from 'hamster-error-tracking';

try {
  await chargeOrder();
} catch (error) {
  const result = await captureException(error, {
    title: 'Checkout | Payment failed',
    description: 'สร้างรายการชำระเงินไม่สำเร็จ ให้ตรวจ payment gateway ก่อนรัน job ซ้ำ',
    severity: 'critical',
    statusCode: 503,
    route: '/api/orders/[id]/pay',
    method: 'POST',
  });

  for (const delivery of result?.deliveries ?? []) {
    if (delivery.status === 'failed') {
      console.warn('Error alert delivery failed', result?.eventId, delivery.reason);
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
| `statusCode` | รหัส HTTP ตั้งแต่ 400 ถึง 599 ถ้าไม่ได้กำหนด ระบบจะลองอ่าน `statusCode` หรือ `status` แบบตัวเลขจาก error |
| `includeGif` | ค่าใน `init()` สำหรับ Discord ค่าเริ่มต้นเปิด GIF ใส่ `false` เพื่อแสดงเฉพาะป้ายสถานะและรายละเอียด |
| `includeMessage` | ควบคุมการแนบข้อความจาก error ต้นฉบับ โดยยังใส่ `description` เองได้ |
| `includeStack` | เปิดเมื่อต้องการแนบ stack frames ต่อท้ายรายละเอียด ค่าเริ่มต้นปิด |

เขียนหัวข้อสั้น ๆ ให้รู้ว่าส่วนใดของระบบล้มเหลว ใช้รายละเอียดบอกผลกระทบและสิ่งที่ควรตรวจสอบต่อ ใช้ชื่อ route แบบ template และเก็บข้อมูลลูกค้า, credentials, request body และ webhook URL ไว้นอกข้อความแจ้งเตือน

Discord ใช้แมวเหลือบมองสำหรับ `4xx`, Ralph “I’m in danger” สำหรับ `5xx` หรือ `critical` และแมวแลบลิ้นสำหรับ error ที่ยังไม่มี HTTP status ป้ายข้อความระบุประเภทเหตุการณ์และรหัส HTTP เมื่อมี ส่วนการ ping ยศใช้ระดับ `critical` ตามเดิม

คัดลอก Event ID, Request ID, Route และ Release จากบล็อก **Diagnostics** ส่วน **Error** จะแสดงชนิด error, ข้อความ, error code และสาเหตุเมื่อมี ตั้งค่า `HAMSTER_INCLUDE_STACK=true` เมื่อต้องการ stack trace สำหรับวิเคราะห์ ส่วน GIF อยู่เป็นภาพย่อมุมขวาบนของ embed

## เลือกจุดดัก error

- **Next.js บน Vercel** คัดลอก `examples/nextjs/instrumentation.ts` แล้วตั้งค่า Webhook ใน environment ไฟล์นี้เรียก `init()` ใน Node.js runtime และผูก `onRequestError` กับ `captureRequestError` หากต้องการกำหนดข้อความราย route ให้สร้าง hook เองแล้วส่งรายละเอียดเป็นอาร์กิวเมนต์ที่สี่ของ `captureRequestError(error, request, context, details)`
- **Elysia บน Bun** ใช้ `onError` ส่วนกลางก่อนประกาศ routes กำหนดข้อความจากชื่อ operation หรือ route template แล้วปล่อยให้ Elysia จัดการ HTTP response ตามเดิม ตัวอย่างอยู่ที่ `examples/elysia/app.ts`
- **เฟรมเวิร์กอื่นและ background jobs** ใช้ `await captureException()` ใน server exception boundary หรือ job handler และส่ง error ต้นฉบับต่อหากระบบใช้มันตัดสินใจ retry ฟังก์ชัน `captureError` ที่ import จากแพ็กเกจเรียกแบบเดียวกันได้

## ตรวจสอบก่อนใช้งาน

ส่งเหตุการณ์ระดับ `error` ในช่องทดสอบเพื่อตรวจหัวข้อ รายละเอียด และ Event ID จากนั้นทดสอบ `critical` ด้วย Role ID ของยศทดสอบที่เปิดให้ mention ได้ ตรวจว่าคนในยศได้รับการแจ้งเตือนตามการตั้งค่าของ Discord และตรวจว่าการส่ง webhook ล้มเหลวแล้วยังคง HTTP response หรือพฤติกรรม error เดิมของแอป
