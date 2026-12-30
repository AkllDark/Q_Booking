const DEV = {
  url: "https://oqfmgtefqullekrexesx.supabase.co",
  key: "sb_publishable_UtWX5W5FOxg7VkRyUmuVtg_FJF5F3qT"
};
const PROD = { 
    url: "https://uptzdonzulfysitjzzfz.supabase.co", 
    key: "sb_publishable_aFLB1xZw9-TyNx_jgPcaMg_tLltctLk" };

// ใช้ PROD เฉพาะเว็บจริงเท่านั้น ที่อื่นทั้งหมด (localhost, IP ในวง LAN, เปิดไฟล์ตรงๆ) ใช้ DEV
// ถ้าเปลี่ยนโดเมนเว็บจริง ต้องแก้ตรงนี้ด้วย
const PROD_HOST = "aklldark.github.io";
const CONFIG = location.hostname === PROD_HOST ? PROD : DEV;