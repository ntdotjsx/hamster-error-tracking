# คู่มือ Developer สำหรับ Hamster Error Tracking

## ติดตั้ง

ใช้ได้กับ **Node.js 22.12+** และ **Bun** (ไม่มี runtime dependencies)

```sh
npm install hamster-error-tracking
# หรือ
bun add hamster-error-tracking
# หรือ
pnpm add hamster-error-tracking
```

## ตั้งค่า Discord และ Environment Variables

1. ใน Discord เข้า **Edit Channel → Integrations → Webhooks** สร้าง Webhook แล้วคัดลอก URL
2. ตั้งค่าตัวแปรในฝั่งเซิร์ฟเวอร์ (ดูตัวอย่างเต็มใน [.env.example](../../../.env.example)):

```dotenv
DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/WEBHOOK_ID/WEBHOOK_TOKEN
HAMSTER_SERVICE_NAME=checkout-api
# DISCORD_DEVELOPER_ROLE_ID=123456789012345678
# HAMSTER_INCLUDE_STACK=true
# NODE_ENV=production
# VERCEL_ENV=production
# VERCEL_GIT_COMMIT_SHA=
```

### ตาราง Environment Variables ทั้งหมด

| ตัวแปร | จำเป็นไหม | ลำดับการอ่านค่า | หน้าที่ |
| --- | --- | --- | --- |
| `DISCORD_WEBHOOK_URL` | จำเป็น (สำหรับ Discord เริ่มต้น) | `init({ webhookUrl })` → `DISCORD_WEBHOOK_URL` | URL ของ Discord Incoming Webhook (ถ้าจะส่งเข้า Thread ให้ต่อ `?thread_id=THREAD_ID`) หากไม่ตั้งและไม่ส่ง `transports` เอง การส่งจะถูกปิดไว้ |
| `HAMSTER_SERVICE_NAME` | ไม่บังคับ | `init({ service })` → `HAMSTER_SERVICE_NAME` → `npm_package_name` → `'app'` | ชื่อบริการที่แสดงใน Discord Context |
| `DISCORD_DEVELOPER_ROLE_ID` | ไม่บังคับ | `init({ roleIds })` → `[DISCORD_DEVELOPER_ROLE_ID]` → `[]` | Role ID ของ Discord (เลข 17–20 หลัก) จะ ping เฉพาะเหตุการณ์ระดับ `critical` |
| `HAMSTER_INCLUDE_STACK` | ไม่บังคับ | `init({ includeStack })` → `HAMSTER_INCLUDE_STACK === 'true'` → `false` | ตั้งเป็น `true` เพื่อแนบบล็อก **Stack trace** ใน Discord |
| `VERCEL_ENV` / `NODE_ENV` | ไม่บังคับ | `init({ environment })` → `VERCEL_ENV` → `NODE_ENV` → `'development'` | ชื่อ environment ที่แสดงใน Discord Context |
| `VERCEL_GIT_COMMIT_SHA` | ไม่บังคับ | `captureException({ release })` → `init({ release })` → `VERCEL_GIT_COMMIT_SHA` | เลข release / commit SHA ในบล็อก Diagnostics |

### จุดวางไฟล์ `.env` ตามสภาพแวดล้อม

- **Next.js บนเครื่อง** — ใส่ใน `.env.local` ที่ root ของโปรเจกต์ เพิ่ม [instrumentation.ts](../../../examples/nextjs/instrumentation.ts) แล้วรีสตาร์ตเซิร์ฟเวอร์
- **Next.js บน Vercel** — ตั้งใน **Project → Settings → Environment Variables** แยก Production / Preview (แนะนำใช้ test webhook สำหรับ Preview) แล้ว redeploy
- **Elysia บน Bun** — ใส่ใน `.env` ที่ root ของโปรเจกต์ Bun โหลดให้อัตโนมัติตอนรัน
- **Node.js** — ตั้งผ่านระบบ deployment หรือรันในเครื่องด้วย `node --env-file=.env server.mjs`

> **ความปลอดภัย:** ห้ามนำตัวแปรเหล่านี้ไปใช้ฝั่ง client และห้ามขึ้นต้นด้วย `NEXT_PUBLIC_` หาก webhook URL รั่วไหลให้สร้างใหม่ทันที

## สร้าง tracker กลางด้วย `init()`

เรียก `init()` ครั้งเดียวตอนเซิร์ฟเวอร์เริ่มทำงาน แพ็กเกจจะอ่านค่าทั้งหมดจาก environment ให้อัตโนมัติ

```ts
import { init } from 'hamster-error-tracking';

// เรียกเปล่า ๆ ได้เลยถ้าตั้ง DISCORD_WEBHOOK_URL ไว้แล้ว
init();

// หรือกำหนดตัวเลือกเพิ่มเติม
init({
  service: 'checkout',
  includeMessage: true,
  includeStack: false,
  includeGif: true,
  timeoutMs: 2000,
  maxInFlight: 8,
});
```

หากไม่มีช่องทางส่ง หรือเรียก `init({ enabled: false })` ฟังก์ชันจับ error จะคืนค่า `undefined`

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
    requestId: 'req-123',
  });

  for (const delivery of result?.deliveries ?? []) {
    if (delivery.status === 'failed') {
      console.warn('Error alert delivery failed', result?.eventId, delivery.reason);
    }
  }

  throw error;
}
```

*(สามารถใช้ `captureError` แทน `captureException` ได้ เป็น alias เดียวกัน)*

| ตัวเลือก | ใช้กับ | พฤติกรรม |
| --- | --- | --- |
| `title` | `captureException` | หัวข้อของ Discord embed สูงสุด 256 ตัวอักษร ค่าเริ่มต้นคือชื่อ error |
| `description` | `captureException` | รายละเอียดที่ Developer เขียนเอง สูงสุด 2,400 ตัวอักษร |
| `severity` | `captureException` | `'error'` (ค่าเริ่มต้น) หรือ `'critical'` เพื่อ ping ยศที่กำหนดไว้ |
| `statusCode` | `captureException` | รหัส HTTP ตั้งแต่ 400 ถึง 599 ถ้าไม่ระบุจะอ่านจาก `error.statusCode` หรือ `error.status` |
| `route` / `method` / `requestId` / `release` / `framework` | `captureException` | ข้อมูลบริบทและ Diagnostics (ตัด query string ออกจาก `route` อัตโนมัติ) |
| `webhookUrl` / `roleIds` | `init` | แทนค่า `DISCORD_WEBHOOK_URL` และ `DISCORD_DEVELOPER_ROLE_ID` (ใส่ได้สูงสุด 10 role IDs) |
| `includeGif` | `init` / `discordWebhook` | ค่าเริ่มต้น `true` ใส่ `false` เพื่อแสดงเฉพาะข้อความและป้ายสถานะ |
| `includeMessage` | `init` / `createTracker` | ค่าเริ่มต้น `true` ใส่ `false` หากต้องการซ่อนข้อความ error และ cause ต้นฉบับ |
| `includeStack` | `init` / `createTracker` | ค่าเริ่มต้น `false` (หรืออ่านจาก `HAMSTER_INCLUDE_STACK=true`) เพื่อแนบ stack frames |
| `timeoutMs` / `maxInFlight` | `init` / `createTracker` | งบเวลาส่งต่อเหตุการณ์ (1–30000 ms, ค่าเริ่มต้น 2000) และจำนวนส่งพร้อมกันสูงสุด (1–128, ค่าเริ่มต้น 8) |

เขียนหัวข้อสั้น ๆ ให้รู้ว่าส่วนใดของระบบล้มเหลว ใช้รายละเอียดบอกผลกระทบและสิ่งที่ควรตรวจสอบต่อ ใช้ชื่อ route แบบ template และเก็บข้อมูลลูกค้า, credentials, request body และ webhook URL ไว้นอกข้อความแจ้งเตือน

Discord ใช้แมวเหลือบมองสำหรับ `4xx`, Ralph "I'm in danger" สำหรับ `5xx` หรือ `critical` และแมวแลบลิ้นสำหรับ error ที่ยังไม่มี HTTP status คัดลอก Event ID, Request ID, Route และ Release จากบล็อก **Diagnostics** ส่วน **Error** จะแสดงชนิด error, ข้อความ, error code/Next.js digest และสาเหตุเมื่อมี

## เลือกจุดดัก error ตามเฟรมเวิร์ก

- **Next.js บน Vercel** — คัดลอก `examples/nextjs/instrumentation.ts` ไปที่ root (หรือ `src/`) ไฟล์นี้เรียก `init()` ใน Node.js runtime และผูก `onRequestError` กับ `captureRequestError` หากต้องการกำหนดข้อความราย route ให้เรียก `captureRequestError(error, request, context, details)` ใน hook เอง
- **Elysia บน Bun** — ใช้ `onError` ส่วนกลางก่อนประกาศ routes ดูตัวอย่างที่ `examples/elysia/app.ts`
- **เฟรมเวิร์กอื่นและ background jobs** — เรียก `init()` ตอนเริ่มโปรเซส และ `await captureException(error, context)` ใน error handler หรือ `catch` แล้ว throw error ต่อตามเดิม
- **เพิ่มช่องทางแจ้งเตือนอื่น** — ส่ง `transports: [discordWebhook(...), customTransport]` เข้า `init()` หรือใช้ `createTracker()` เมื่อต้องการ tracker แยกอิสระหลายตัว

## ตรวจสอบก่อนใช้งาน

ส่งเหตุการณ์ระดับ `error` ในช่องทดสอบเพื่อตรวจหัวข้อ รายละเอียด และ Event ID จากนั้นทดสอบ `critical` ด้วย Role ID ของยศทดสอบที่เปิดให้ mention ได้ ตรวจว่าคนในยศได้รับการแจ้งเตือนตามการตั้งค่าของ Discord และตรวจว่าการส่ง webhook ล้มเหลวแล้วยังคง HTTP response หรือพฤติกรรม error เดิมของแอป
