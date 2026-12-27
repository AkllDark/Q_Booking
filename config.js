const DEV = {
  url: "https://oqfmgtefqullekrexesx.supabase.co",
  key: "sb_publishable_UtWX5W5FOxg7VkRyUmuVtg_FJF5F3qT"
};
const PROD = { url: "", key: "" }; // เติมทีหลัง

const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname);
const CONFIG = isLocal ? DEV : PROD;