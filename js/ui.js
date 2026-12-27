// ตัวช่วยที่ทุกหน้าใช้ร่วมกัน
const $ = id => document.getElementById(id);

// กันข้อความที่ลูกค้ากรอกกลายเป็นโค้ด HTML
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const TZ = "Asia/Bangkok";
const timeText = d => new Intl.DateTimeFormat("th-TH", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(d));
const dateText = d => new Intl.DateTimeFormat("th-TH", { timeZone: TZ, weekday: "long", day: "numeric", month: "short", year: "numeric" }).format(new Date(d));
// เวลาปัจจุบันตามฐานข้อมูล เพราะนาฬิกาแต่ละเครื่องอาจไม่ตรง (ปรับทุกครั้งที่ดึงข้อมูล)
let clockOffset = 0;
const now = () => Date.now() + clockOffset;
const minutesSince = d => Math.max(0, Math.floor((now() - new Date(d)) / 60000));
const waitText = n => "~" + n * Api.MINUTES_PER_QUEUE + " นาที";

const ERROR_TEXT = {
  OFFLINE: "ขาดการเชื่อมต่อ กรุณาลองใหม่",
  TIMEOUT: "การเชื่อมต่อช้าเกินไป กรุณาลองใหม่",
  CLOSED: "ขณะนี้ปิดรับคิว",
  CONFLICT: "สถานะคิวเปลี่ยนไปแล้ว อัปเดตข้อมูลให้ใหม่แล้ว",
  NO_WAITING: "ไม่มีคิวที่รออยู่",
  BAD_NAME: "กรุณากรอกชื่อ 1-100 ตัวอักษร",
  BAD_PARTY_SIZE: "จำนวนคนต้องอยู่ระหว่าง 1-20",
  BAD_PHONE: "เบอร์โทรต้องเป็นตัวเลข 9-10 หลัก ขึ้นต้นด้วย 0"
};
const errorText = e => ERROR_TEXT[e.message] || "เกิดข้อผิดพลาด กรุณาลองใหม่";

// เปลี่ยน HTML เฉพาะเมื่อเนื้อหาต่างจากเดิม หน้าจอจะได้ไม่กระตุก
function setHtml(el, html) {
  if (el._html !== html) { el._html = html; el.innerHTML = html; }
}

// ป้ายสถานะการเชื่อมต่อ มุมขวาบน
function setOnline(ok) {
  const el = $("conn");
  el.className = "inline-flex items-center gap-2 px-3 py-1 rounded-full shrink-0 font-label text-label-sm " +
    (ok ? "bg-success-container text-on-success-container" : "bg-light-error-container text-light-on-error-container");
  setHtml(el, `<span class="w-2 h-2 rounded-full ${ok ? "bg-success" : "bg-light-error"}"></span>${ok ? "ออนไลน์" : "ขาดการเชื่อมต่อ"}`);
}

// รอผลไม่เกิน 10 วินาที
function withTimeout(promise, ms = 10000) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("TIMEOUT")), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// ดึงข้อมูลใหม่ทุก 5 วินาที ถ้าดึงไม่ได้จะคงข้อมูลล่าสุดไว้
// รอบอัตโนมัติจะไม่เริ่มถ้ารอบเก่ายังไม่จบ ไม่งั้นเน็ตช้าจะไม่มีรอบไหนได้แสดงผลเลย
function startPolling(getData, render) {
  let latest = 0, loading = false;
  async function refresh() {
    const mine = ++latest;
    loading = true;
    const sentAt = Date.now();
    try {
      const data = await withTimeout(getData());
      if (mine !== latest) return;
      // เทียบกับกึ่งกลางช่วงที่รอผล เพื่อหักเวลาเดินทางของข้อมูล
      if (data?.server_time) clockOffset = Date.parse(data.server_time) - (sentAt + Date.now()) / 2;
      setOnline(true);
      render(data);
    } catch (e) {
      if (mine === latest) setOnline(false);
      if (!ERROR_TEXT[e.message]) console.error(e);
    } finally {
      if (mine === latest) loading = false;
    }
  }
  setInterval(() => { if (!loading) refresh(); }, 5000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  window.addEventListener("online", refresh);
  window.addEventListener("offline", () => setOnline(false));
  refresh();
  return refresh;
}

// กล่องยืนยัน คืนค่า true เมื่อกดยืนยัน
function confirmBox({ title, detail, yes, no = "ไม่ใช่" }) {
  const box = document.createElement("dialog");
  box.setAttribute("aria-labelledby", "confirm-title");
  box.innerHTML = `
    <div class="rounded-lg bg-light-surface-container-lowest text-light-on-surface p-6 flex flex-col gap-5 font-body">
      <div class="flex flex-col gap-1.5">
        <h2 id="confirm-title" class="font-headline text-title-lg">${esc(title)}</h2>
        <p class="text-body-lg text-light-on-surface-variant break-words">${esc(detail)}</p>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <button value="no" autofocus class="px-4 py-3 rounded-md border border-light-outline-variant font-label text-label-lg hover:bg-light-surface-variant">${esc(no)}</button>
        <button value="yes" class="px-4 py-3 rounded-md bg-light-error text-light-on-error font-label text-label-lg hover:opacity-90">${esc(yes)}</button>
      </div>
    </div>`;
  document.body.append(box);
  return new Promise(resolve => {
    box.addEventListener("click", e => {
      const b = e.target.closest("button");
      if (b) box.close(b.value);
    });
    box.addEventListener("close", () => { box.remove(); resolve(box.returnValue === "yes"); });
    box.showModal();
  });
}
