// ข้อมูลจำลอง (mock) เก็บใน localStorage ของเบราว์เซอร์นี้เท่านั้น
// ทุกหน้าคุยกับข้อมูลผ่านไฟล์นี้ที่เดียว ตอนต่อ Supabase จะแก้แค่ไฟล์นี้
// ชื่อฟังก์ชันตรงกับ Spec v2 ข้อ 7
const Api = (() => {
  const DB_KEY = "qb_mock_db";
  const MINE_KEY = "qb_my_ticket";

  const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
  const ago = min => new Date(Date.now() - min * 60000).toISOString();
  const newId = () => "q-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  const fail = code => { throw new Error(code); };

  function seed() {
    const db = { is_open: true, counters: {}, queues: [], events: [] };
    const people = [
      ["คุณมานี", 2, "done", 40], ["คุณปิติ", 3, "skipped", 32], ["คุณสมชาย", 4, "serving", 22],
      ["คุณวิภา", 2, "waiting", 8], ["คุณกิตติ", 3, "waiting", 5], ["คุณนภา", 5, "waiting", 3]
    ];
    people.forEach(([name, size, status, min], i) => {
      const q = insert(db, name, size, i === 4 ? null : "080000000" + (i + 1));
      q.status = status;
      q.created_at = ago(min);
      if (status !== "waiting") q.last_called_at = ago(status === "serving" ? 1 : 15);
    });
    return db;
  }

  function load() {
    try {
      const db = JSON.parse(localStorage.getItem(DB_KEY));
      if (db && db.queues) return db;
    } catch (e) { /* ข้อมูลเสีย ให้เริ่มใหม่ */ }
    const db = seed();
    save(db);
    return db;
  }
  const save = db => localStorage.setItem(DB_KEY, JSON.stringify(db));

  function insert(db, name, size, phone) {
    const date = today();
    const no = (db.counters[date] || 0) + 1;
    db.counters[date] = no;
    const q = {
      id: newId(), queue_date: date, seq_no: no, queue_code: "A" + String(no).padStart(3, "0"),
      customer_name: name, party_size: size, phone: phone, status: "waiting",
      created_at: new Date().toISOString(), last_called_at: null, finished_at: null
    };
    db.queues.push(q);
    log(db, q, "customer", "create");
    return q;
  }
  const log = (db, q, actor, action) =>
    db.events.push({ queue_id: q.id, actor, action, created_at: new Date().toISOString() });

  const of = (db, status) =>
    db.queues.filter(q => q.queue_date === today() && q.status === status).sort((a, b) => a.seq_no - b.seq_no);
  const current = db => of(db, "serving")[0] || null;

  // จำลองการเรียก server: มีเวลารอเล็กน้อย และล้มเหลวเมื่อเน็ตหลุด
  async function call(work) {
    await new Promise(r => setTimeout(r, 150));
    if (!navigator.onLine) fail("OFFLINE");
    const db = load();
    const result = work(db);
    save(db);
    return result;
  }
  // คิวปัจจุบันที่หน้าจอเห็น ต้องตรงกับในข้อมูล (กันกดพร้อมกันหลายเครื่อง)
  function expectCurrent(db, seenId) {
    const cur = current(db);
    if ((cur ? cur.id : null) !== (seenId || null)) fail("CONFLICT");
    return cur;
  }
  function finish(db, q) {
    q.status = "done";
    q.finished_at = new Date().toISOString();
    log(db, q, "staff", "finish");
  }
  function move(db, id, from, to, actor, action) {
    const q = db.queues.find(x => x.id === id && x.queue_date === today());
    if (!q || !from.includes(q.status)) fail("CONFLICT");
    q.status = to;
    if (to === "cancelled") q.finished_at = new Date().toISOString();
    log(db, q, actor, action);
    return q;
  }

  return {
    MINUTES_PER_QUEUE: 4,

    // ลูกค้า
    getShopStatus: () => call(db => ({
      is_open: db.is_open, now_serving: current(db)?.queue_code || null, waiting_count: of(db, "waiting").length
    })),
    createQueue: ({ name, party_size, phone }) => call(db => {
      if (!db.is_open) fail("CLOSED");
      name = String(name || "").trim();
      if (!name || name.length > 100) fail("BAD_NAME");
      if (!Number.isInteger(party_size) || party_size < 1 || party_size > 20) fail("BAD_PARTY_SIZE");
      if (phone && !/^0\d{8,9}$/.test(phone)) fail("BAD_PHONE");
      const q = insert(db, name, party_size, phone || null);
      return { id: q.id, queue_code: q.queue_code };
    }),
    getTicket: id => call(db => {
      const q = db.queues.find(x => x.id === id);
      if (!q) return null;
      return {
        id: q.id, queue_code: q.queue_code, customer_name: q.customer_name, party_size: q.party_size,
        status: q.queue_date === today() ? q.status : "expired",
        created_at: q.created_at, last_called_at: q.last_called_at,
        ahead: of(db, "waiting").filter(x => x.seq_no < q.seq_no).length,
        now_serving: current(db)?.queue_code || null
      };
    }),
    cancelMyQueue: id => call(db => { move(db, id, ["waiting"], "cancelled", "customer", "cancel"); }),

    // จอร้าน: ส่งเฉพาะเลขคิว ไม่มีชื่อ เบอร์ และจำนวนคน
    getDisplay: () => call(db => {
      const cur = current(db), waiting = of(db, "waiting");
      return {
        is_open: db.is_open, waiting_count: waiting.length, next: waiting.slice(0, 5).map(q => q.queue_code),
        now_serving: cur?.queue_code || null, last_called_at: cur?.last_called_at || null
      };
    }),

    // พนักงาน
    staffGetQueues: () => call(db => ({
      is_open: db.is_open, serving: current(db), waiting: of(db, "waiting"),
      skipped: of(db, "skipped"), done_count: of(db, "done").length
    })),
    staffNext: seenId => call(db => {
      const cur = expectCurrent(db, seenId), next = of(db, "waiting")[0];
      if (!next) fail("NO_WAITING");
      if (cur) finish(db, cur);
      next.status = "serving";
      next.last_called_at = new Date().toISOString();
      log(db, next, "staff", "call");
      return next.queue_code;
    }),
    staffFinish: seenId => call(db => {
      const cur = expectCurrent(db, seenId);
      if (!cur) fail("CONFLICT");
      finish(db, cur);
    }),
    staffRecall: seenId => call(db => {
      const cur = expectCurrent(db, seenId);
      if (!cur) fail("CONFLICT");
      cur.last_called_at = new Date().toISOString();
      log(db, cur, "staff", "recall");
    }),
    staffSkip: seenId => call(db => {
      const cur = expectCurrent(db, seenId);
      if (!cur) fail("CONFLICT");
      cur.status = "skipped";
      log(db, cur, "staff", "skip");
    }),
    staffRestore: id => call(db => { move(db, id, ["skipped"], "waiting", "staff", "restore").last_called_at = null; }),
    staffCancel: id => call(db => { move(db, id, ["waiting", "skipped"], "cancelled", "staff", "cancel"); }),
    staffSetOpen: open => call(db => { db.is_open = Boolean(open); }),

    // บัตรคิวของเครื่องนี้
    getMyTicketId: () => localStorage.getItem(MINE_KEY),
    setMyTicketId: id => id ? localStorage.setItem(MINE_KEY, id) : localStorage.removeItem(MINE_KEY),

    // ใช้ตอนทดลองเท่านั้น ลบออกเมื่อต่อ Supabase
    demoReset: () => { save(seed()); localStorage.removeItem(MINE_KEY); },
    demoAddCustomer: () => {
      const names = ["คุณอารี", "คุณธนา", "คุณเมษา", "คุณก้อง", "คุณฟ้า"];
      return Api.createQueue({
        name: names[Math.floor(Math.random() * names.length)], party_size: 1 + Math.floor(Math.random() * 6), phone: "0800000099"
      });
    }
  };
})();
