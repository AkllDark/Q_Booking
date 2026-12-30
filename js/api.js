// ทุกหน้าคุยกับ Supabase ผ่านไฟล์นี้ที่เดียว (ต้องโหลด config.js ก่อน)
// แต่ละฟังก์ชันเรียก database function ใน sql/002_functions.sql
const Api = (() => {
  const MINE_KEY = "qb_my_ticket";
  const REQUEST_KEY = "qb_request_id";

  // ไม่ใช้ crypto.randomUUID เพราะใช้ไม่ได้เมื่อเปิดผ่าน http://IP ในวง LAN
  function newId() {
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = b[6] & 0x0f | 0x40;
    b[8] = b[8] & 0x3f | 0x80;
    return [...b].map(x => x.toString(16).padStart(2, "0")).join("").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
  }
  const isId = id => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

  // เรียก database function ถ้าไม่สำเร็จจะ throw รหัส error ตาม ERROR_TEXT ใน js/ui.js
  async function rpc(name, args = {}) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 10000);
    let res, text;
    try {
      res = await fetch(CONFIG.url + "/rest/v1/rpc/" + name, {
        method: "POST",
        headers: { apikey: CONFIG.key, "Content-Type": "application/json" },
        body: JSON.stringify(args),
        signal: abort.signal
      });
      text = await res.text();
    } catch (e) {
      throw new Error(abort.signal.aborted ? "TIMEOUT" : "OFFLINE");
    } finally {
      clearTimeout(timer);
    }
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { /* ไม่ใช่ JSON ให้ดูจากสถานะ */ }
    if (!res.ok) throw new Error(data?.message || "HTTP " + res.status);
    return data;
  }
  // ไม่มีคิวปัจจุบันต้องส่ง null (undefined จะหายไปตอนแปลงเป็น JSON)
  const seen = id => ({ p_seen_id: id || null });

  return {
    MINUTES_PER_QUEUE: 4,

    // ลูกค้า
    getShopStatus: () => rpc("get_shop_status"),
    // request_id เดิมในวันเดียวกันได้คิวเดิมเสมอ ส่งซ้ำเมื่อเน็ตสะดุดจึงไม่ได้ 2 คิว
    createQueue: ({ name, party_size, phone, request_id }) =>
      rpc("create_queue", { p_name: name, p_party_size: party_size, p_phone: phone || null, p_request_id: request_id }),
    // id ผิดรูปแบบให้ถือว่าไม่พบ ไม่ต้องถาม server (ฐานข้อมูลจะตอบเป็น error)
    getTicket: async id => isId(id) ? rpc("get_ticket", { p_id: id }) : null,
    cancelMyQueue: id => rpc("cancel_my_queue", { p_id: id }),

    // จอร้าน: ได้เฉพาะเลขคิว ไม่มีชื่อ เบอร์ และจำนวนคน
    getDisplay: () => rpc("get_display"),

    // พนักงาน: seenId = คิวปัจจุบันที่หน้าจอเห็น ใช้กันกดพร้อมกันหลายเครื่อง
    staffGetQueues: () => rpc("staff_get_queues"),
    staffNext: seenId => rpc("staff_next", seen(seenId)),
    staffFinish: seenId => rpc("staff_finish", seen(seenId)),
    staffRecall: seenId => rpc("staff_recall", seen(seenId)),
    staffSkip: seenId => rpc("staff_skip", seen(seenId)),
    staffRestore: id => rpc("staff_restore", { p_id: id }),
    staffCancel: id => rpc("staff_cancel", { p_id: id }),
    staffSetOpen: open => rpc("staff_set_open", { p_open: open }),

    // บัตรคิวของเครื่องนี้
    getMyTicketId: () => localStorage.getItem(MINE_KEY),
    setMyTicketId: id => id ? localStorage.setItem(MINE_KEY, id) : localStorage.removeItem(MINE_KEY),

    // รหัสคำขอรับคิว เก็บไว้จนกว่าจะรู้ผลว่าได้คิวแล้ว
    getRequestId: () => {
      let id = localStorage.getItem(REQUEST_KEY);
      if (!isId(id)) localStorage.setItem(REQUEST_KEY, id = newId());
      return id;
    },
    clearRequestId: () => localStorage.removeItem(REQUEST_KEY)
  };
})();
