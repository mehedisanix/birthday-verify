const BASE_URL = "https://everify.bdris.gov.bd";
const OCR_API_URL = "https://api.ocr.space/parse/image";
const DEFAULT_OCR_API_KEY = "K87822842088957";
const DEFAULT_ADMIN_PASSWORD = "5274100";
const KV_STATE_KEY = "bdris_ubrn_worker_state_v2";

const CREDITS = {
  Api_Owner: "@MehediSanix",
  Developer: "@XrootCodeX",
  Telegram: "@CobraX_Expire"
};

const MEMORY_STATE = {
  apiEnabled: true
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export default {
  async fetch(request, env, ctx) {
    const urlObj = new URL(request.url);
    const pathname = urlObj.pathname;

    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Accept, x-admin-password"
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const jsonResponse = (data, status = 200) =>
      new Response(JSON.stringify(data, null, 2), {
        status,
        headers: {
          "Content-Type": "application/json; charset=UTF-8",
          "Cache-Control": "no-store",
          ...corsHeaders
        }
      });

    const htmlResponse = (html, status = 200) =>
      new Response(html, {
        status,
        headers: {
          "Content-Type": "text/html; charset=UTF-8",
          "Cache-Control": "no-store",
          ...corsHeaders
        }
      });

    const kv = env && env.API_KV ? env.API_KV : null;
    const adminPass = env && env.ADMIN_PASSWORD ? String(env.ADMIN_PASSWORD) : DEFAULT_ADMIN_PASSWORD;
    const ocrApiKey = (env && env.OCR_API_KEY ? String(env.OCR_API_KEY) : DEFAULT_OCR_API_KEY).trim();
    const state = await loadState(kv);

    // Admin Control UI
    if (pathname === "/admin" && request.method === "GET") {
      return htmlResponse(renderAdminHtml(state.apiEnabled, Boolean(kv)), 200);
    }

    // Admin API Endpoints
    if (pathname.startsWith("/admin/api/")) {
      const headerPass = request.headers.get("x-admin-password") || "";
      let bodyData = {};
      if (request.method === "POST") {
        try {
          bodyData = await request.json();
        } catch {
          bodyData = {};
        }
      }

      const authPass = headerPass || bodyData.password || "";
      if (!authPass || authPass !== adminPass) {
        return jsonResponse({
          code: 401,
          status: false,
          message: "ভুল অ্যাডমিন পাসওয়ার্ড।",
          ...CREDITS
        }, 401);
      }

      if (pathname === "/admin/api/toggle" && request.method === "POST") {
        state.apiEnabled = typeof bodyData.enabled === "boolean" ? bodyData.enabled : !state.apiEnabled;
        await saveState(kv, state);
        return jsonResponse({
          code: 200,
          status: true,
          apiEnabled: state.apiEnabled,
          storage: kv ? "Cloudflare KV" : "Memory",
          ...CREDITS
        }, 200);
      }

      return jsonResponse({
        code: 404,
        status: false,
        message: "Admin endpoint not found.",
        ...CREDITS
      }, 404);
    }

    // Permanent KV-backed API On/Off check
    if (!state.apiEnabled) {
      return jsonResponse({
        code: 503,
        status: false,
        message: "API সাময়িকভাবে বন্ধ রাখা হয়েছে। আপডেটের জন্য @CobraX_Empire চ্যানেলে যুক্ত থাকুন।",
        ...CREDITS
      }, 503);
    }

    // Extract ubrn and dob from GET or POST
    let ubrn = urlObj.searchParams.get("ubrn") || "";
    let dob = urlObj.searchParams.get("dob") || "";

    if ((!ubrn || !dob) && request.method === "POST") {
      const ct = (request.headers.get("content-type") || "").toLowerCase();
      try {
        if (ct.includes("application/json")) {
          const body = await request.json();
          if (!ubrn) ubrn = body?.ubrn ?? "";
          if (!dob) dob = body?.dob ?? "";
        } else if (ct.includes("application/x-www-form-urlencoded")) {
          const form = await request.formData();
          if (!ubrn) ubrn = form.get("ubrn") ?? "";
          if (!dob) dob = form.get("dob") ?? "";
        }
      } catch {}
    }

    ubrn = String(ubrn).trim();
    dob = String(dob).trim();

    if (!ubrn || !dob) {
      return jsonResponse({
        code: 400,
        status: false,
        message: "Please provide UBRN and DOB",
        usage: {
          GET: "/?ubrn=20186113154117630&dob=2018-10-12",
          POST: 'curl -X POST / -d "ubrn=20186113154117630&dob=2018-10-12"',
          parameters: {
            ubrn: "17 digit number",
            dob: "YYYY-MM-DD"
          }
        },
        ...CREDITS
      }, 400);
    }

    if (!/^\d{17}$/.test(ubrn)) {
      return jsonResponse({
        code: 400,
        status: false,
        message: "UBRN must be 17 digits",
        ...CREDITS
      }, 400);
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
      return jsonResponse({
        code: 400,
        status: false,
        message: "DOB must be YYYY-MM-DD",
        ...CREDITS
      }, 400);
    }

    const result = await autoVerifyBirth(ubrn, dob, ocrApiKey);
    const httpStatus = typeof result.code === "number" ? result.code : 200;
    return jsonResponse({
      ...result,
      ...CREDITS
    }, httpStatus >= 200 && httpStatus < 600 ? httpStatus : 200);
  }
};

function parseAndSolveMath(text) {
  if (!text || !String(text).trim()) return null;

  const patterns = [
    /(\d+)\s*\+\s*(\d+)\s*=\s*\?/i,
    /(\d+)\s*\+\s*(\d+)/i,
    /(\d+)\s*([\+\-])\s*(\d+)\s*=\s*\?/i,
    /(\d+)\s*([\+\-])\s*(\d+)/i,
    /(\d+)\s*\-\s*(\d+)/i
  ];

  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) {
      if (match[3] !== undefined && match[2] !== undefined) {
        const num1 = parseInt(match[1], 10);
        const op = match[2];
        const num2 = parseInt(match[3], 10);
        const answer = op === "+" ? num1 + num2 : num1 - num2;
        if (answer >= 0 && answer <= 100) return answer;
      } else if (match[2] !== undefined) {
        const num1 = parseInt(match[1], 10);
        const num2 = parseInt(match[2], 10);
        const answer = num1 + num2;
        if (answer >= 0 && answer <= 100) return answer;
      }
    }
  }
  return null;
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, chunk);
  }
  return btoa(binary);
}

async function solveCaptchaWithOCR(imageBuffer, ocrApiKey) {
  if (!ocrApiKey) return null;

  const base64Str = arrayBufferToBase64(imageBuffer);
  const engines = [3, 2, 1];

  for (const engine of engines) {
    try {
      const formBody = new URLSearchParams({
        apikey: ocrApiKey,
        language: "eng",
        isOverlayRequired: "false",
        base64Image: `data:image/gif;base64,${base64Str}`,
        OCREngine: String(engine),
        detectOrientation: "true",
        scale: "true"
      });

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30000);

      let res;
      try {
        res = await fetch(OCR_API_URL, {
          method: "POST",
          signal: controller.signal,
          headers: {
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: formBody.toString()
        });
      } finally {
        clearTimeout(timeoutId);
      }

      if (!res.ok) continue;

      const json = await res.json();
      if (json && Number(json.OCRExitCode) === 1) {
        const parsedText = json?.ParsedResults?.[0]?.ParsedText || "";
        if (!parsedText.trim()) continue;

        const ans = parseAndSolveMath(parsedText);
        if (ans !== null) {
          return ans;
        }
      }
    } catch {}
  }

  return null;
}

function extractCookiesFromHeaders(headers) {
  const cookieMap = {};
  if (typeof headers.getSetCookie === "function") {
    const setCookies = headers.getSetCookie();
    for (const line of setCookies) {
      const firstPart = line.split(";")[0] || "";
      const eqIdx = firstPart.indexOf("=");
      if (eqIdx > 0) {
        const k = firstPart.slice(0, eqIdx).trim();
        const v = firstPart.slice(eqIdx + 1).trim();
        cookieMap[k] = v;
      }
    }
  } else {
    const rawCookie = headers.get("set-cookie") || "";
    const parts = rawCookie.split(/,(?=\s*[^;=]+=[^;]+)/);
    for (const item of parts) {
      const firstPart = item.split(";")[0] || "";
      const eqIdx = firstPart.indexOf("=");
      if (eqIdx > 0) {
        const k = firstPart.slice(0, eqIdx).trim();
        const v = firstPart.slice(eqIdx + 1).trim();
        cookieMap[k] = v;
      }
    }
  }
  return Object.entries(cookieMap)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

function stripTags(str) {
  return String(str || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function resolveUrl(src) {
  if (!src) return "";
  try {
    return new URL(src, BASE_URL).toString();
  } catch {
    return src;
  }
}

async function fetchImageAsDataUri(imgUrl, sessionCookies) {
  if (!imgUrl) return "";
  try {
    const headers = {
      "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
      "Referer": `${BASE_URL}/`,
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
    };
    if (sessionCookies) headers.Cookie = sessionCookies;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    let res;
    try {
      res = await fetch(imgUrl, { method: "GET", signal: controller.signal, headers });
    } finally {
      clearTimeout(timeoutId);
    }

    if (!res.ok) return "";
    const contentType = (res.headers.get("content-type") || "image/png").split(";")[0].trim();
    const buf = await res.arrayBuffer();
    if (!buf || buf.byteLength === 0) return "";
    return `data:${contentType};base64,${arrayBufferToBase64(buf)}`;
  } catch {
    return "";
  }
}

async function extractImagesFromHtml(html, sessionCookies) {
  const images = [];
  const seen = new Set();
  const imgRegex = /<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
  let match;

  while ((match = imgRegex.exec(html)) !== null) {
    const rawSrc = (match[1] || "").trim();
    if (!rawSrc || rawSrc.toLowerCase().includes("defaultcaptcha/generate")) continue;

    const fullUrl = resolveUrl(rawSrc);
    if (seen.has(fullUrl)) continue;
    seen.add(fullUrl);

    const dataUri = rawSrc.startsWith("data:image/")
      ? rawSrc
      : await fetchImageAsDataUri(fullUrl, sessionCookies);

    images.push({
      url: fullUrl,
      imageBase64: dataUri
    });

    if (images.length >= 5) break;
  }

  return images;
}

function extractDataFromHtml(html) {
  const data = {
    personNameBn: "",
    personNameEn: "",
    ubrn: "",
    personDob: "",
    gender: "",
    fatherNameBn: "",
    fatherNameEn: "",
    motherNameBn: "",
    motherNameEn: "",
    birthPlaceBn: "",
    birthPlaceEn: "",
    officeAddressBn: "",
    officeAddressEn: "",
    officeId: 0,
    phone: "",
    foreign: false
  };

  let m;
  if ((m = /নিবন্ধিত ব্যক্তির নাম\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i.exec(html))) {
    data.personNameBn = stripTags(m[1]);
  }
  if ((m = /Registered Person Name\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i.exec(html))) {
    data.personNameEn = stripTags(m[1]);
  }
  if ((m = /Birth Registration Number[\s\S]*?<b>([\s\S]*?)<\/b>/i.exec(html))) {
    data.ubrn = stripTags(m[1]);
  }
  if ((m = /Date of Birth[\s\S]*?<tr>[\s\S]*?<td[^>]*>([\s\S]*?)<\/td>/i.exec(html))) {
    data.personDob = stripTags(m[1]);
  }
  if ((m = /Sex[\s\S]*?<tr>[\s\S]*?<td[^>]*>[\s\S]*?<\/td>[\s\S]*?<td[^>]*>[\s\S]*?<\/td>[\s\S]*?<td[^>]*>([\s\S]*?)<\/td>/i.exec(html))) {
    data.gender = stripTags(m[1]);
  }
  if ((m = /পিতার নাম\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i.exec(html))) {
    data.fatherNameBn = stripTags(m[1]);
  }
  if ((m = /Father's Name\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i.exec(html))) {
    data.fatherNameEn = stripTags(m[1]);
  }
  if ((m = /মাতার নাম\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i.exec(html))) {
    data.motherNameBn = stripTags(m[1]);
  }
  if ((m = /Mother's Name\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i.exec(html))) {
    data.motherNameEn = stripTags(m[1]);
  }
  if ((m = /জন্মস্থান\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i.exec(html))) {
    data.birthPlaceBn = stripTags(m[1]);
  }
  if ((m = /Place of Birth\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i.exec(html))) {
    data.birthPlaceEn = stripTags(m[1]);
  }
  if ((m = /Registration Office[\s\S]*?<tr>[\s\S]*?<td[^>]*>[\s\S]*?<\/td>[\s\S]*?<td[^>]*>([\s\S]*?)<\/td>/i.exec(html))) {
    const addr = stripTags(m[1]);
    data.officeAddressEn = addr;
    data.officeAddressBn = addr;
  }

  return data;
}

function detectGender(nameBn, nameEn) {
  const nameLower = String(nameEn || "").toLowerCase().trim();
  const nameBnLower = String(nameBn || "").toLowerCase().trim();

  const maleNames = [
    "md", "mohammad", "muhammad", "mohammed", "mamun", "rahim", "karim",
    "jabbar", "salam", "kader", "shah", "ali", "hasan", "hossain",
    "yousuf", "yusuf", "ibrahim", "ismail", "abdul", "abdullah",
    "umar", "usman", "hanif", "rashid", "aziz", "rahman",
    "latif", "saleh", "nasir", "tariq", "zaman", "ahmed",
    "shihab", "pervej", "zahed", "chowdhury", "kabir", "sarker",
    "mia", "islam", "khan", "sheikh"
  ];

  const femaleNames = [
    "mst", "begum", "khatun", "akter", "sultana", "nur", "nasima",
    "nargis", "jahan", "farida", "fatema", "fatima", "hamida",
    "halima", "khadija", "mariam", "maria", "monira", "mousumi",
    "nadia", "nasrin", "nazma", "naznin", "nurjahan", "parvin",
    "rokeya", "sabina", "safina", "sahida", "salma", "samira",
    "sanjida", "sathi", "selina", "shahida", "shakila", "shamima",
    "shamoli", "shanta", "sheuli", "shila", "shirin", "shobha",
    "shohagi", "shoma", "shukla", "sima", "siraji", "sirin",
    "sraboni", "suhana", "sunita", "tabassum", "taslima", "tina",
    "tripti", "uma", "urmi", "yasmin", "zannat", "zohra",
    "shahana", "aktera", "jahanara", "farzana"
  ];

  for (const n of maleNames) {
    if (nameLower.includes(n)) return { genderBn: "পুরুষ", genderEn: "Male" };
  }
  for (const n of femaleNames) {
    if (nameLower.includes(n)) return { genderBn: "নারী", genderEn: "Female" };
  }

  const maleBn = [
    "মো", "মোঃ", "মোহাম্মদ", "মুহাম্মদ", "আব্দুল", "আলী", "হাসান",
    "হোসেন", "ইসলাম", "খান", "শেখ", "সরকার", "মিয়া", "কাদের",
    "সালাম", "রহিম", "করিম", "জব্বার", "শাহ", "ইউসুফ", "ইব্রাহিম",
    "ইসমাইল", "উমর", "উসমান", "হানিফ", "রশিদ", "আজিজ", "রহমান",
    "লতিফ", "সালেহ", "নাসির", "তারিক", "জামান", "আহমেদ", "আকরাম",
    "আশরাফ", "আইয়ুব", "বাদল", "বাহার", "বাবুল", "বদশা", "বদি",
    "চৌধুরী", "দুলাল", "ফারুক", "গোলাম", "হারুন", "জালাল", "কালাম",
    "কামাল", "কাশেম", "খালেদ", "মধু", "মাহবুব", "মজিদ", "মানিক",
    "মিরাজ", "মনির", "মোরশেদ", "মোশাররফ", "মঈন", "মুরাদ", "নুর",
    "নুরু", "পাহলোয়ান", "পাশা", "পাটোয়ারী", "রাজু", "রানা", "রনি",
    "রুবেল", "সাবুর", "সাফি", "শফি", "শাহিদ", "শামস", "শরিফ",
    "শাওন", "সিরাজ", "সোহেল", "সুলতান", "সুমন", "তানভির", "তাহের",
    "তৌহিদ", "ওয়াহিদ", "জহির", "জাকির", "শিহাব", "পারভেজ", "জাহেদ"
  ];

  const femaleBn = [
    "মোসা", "মোছা", "মোসা:", "মোছা:", "বেগম", "খাতুন", "আক্তার",
    "আক্তারা", "আখতার", "সুলতানা", "নুর", "নাসিমা", "নার্গিস",
    "জাহান", "জাহানারা", "ফরিদা", "ফাতেমা", "ফাতিমা", "হামিদা",
    "হালিমা", "খাদিজা", "মরিয়ম", "মারিয়াম", "মারিয়া", "মুনিরা",
    "মৌসুমী", "নাদিয়া", "নাদিরা", "নাসরিন", "নাজমা", "নাজনীন",
    "নুরজাহান", "পারভীন", "রোকেয়া", "রুপালী", "সাবিনা", "সাফিনা",
    "সাহিদা", "সালমা", "সমিরা", "সানজিদা", "সাথী", "সেলিনা",
    "শাহিদা", "শাকিলা", "শামীমা", "শামীম", "শামলী", "শান্তা",
    "শিউলী", "শিলা", "শিরীন", "শোভা", "শহাগী", "শোমা", "শুক্লা",
    "সীমা", "সিরাজী", "সিরিন", "শ্রাবণী", "সুহানা", "সুনীতা",
    "তাবাসসুম", "তাসলিমা", "টিনা", "তৃপ্তি", "উমা", "উর্মি",
    "ইয়াসমিন", "জান্নাত", "জোহরা", "শাহানা"
  ];

  for (const n of maleBn) {
    if (nameBnLower.includes(n.toLowerCase())) return { genderBn: "পুরুষ", genderEn: "Male" };
  }
  for (const n of femaleBn) {
    if (nameBnLower.includes(n.toLowerCase())) return { genderBn: "নারী", genderEn: "Female" };
  }

  return { genderBn: "অজানা", genderEn: "Unknown" };
}

function determineReligion(nameBn, nameEn, fatherName, motherName) {
  const full = `${nameBn || ""} ${nameEn || ""} ${fatherName || ""} ${motherName || ""}`.toLowerCase();
  const islam = ["md", "mst", "মোঃ", "বেগম", "মিয়া", "সরকার", "মন্ডল", "আকন্দ", "akanda", "ইসলাম", "islam", "আক্তার", "আল", "আমিন"];
  const hindu = ["শ্রী", "কুমার", "চন্দ্র", "দাস", "রায়", "দেব"];
  const christian = ["costey", "snal", "costa", "কস্তা", "কস্তে", "ক্রুস", "ক্রুজ", "মধু", "পালমা"];

  for (const k of islam) if (full.includes(k.toLowerCase())) return { bn: "ইসলাম", en: "Islam" };
  for (const k of hindu) if (full.includes(k.toLowerCase())) return { bn: "হিন্দু", en: "Hindu" };
  for (const k of christian) if (full.includes(k.toLowerCase())) return { bn: "খ্রিস্টান", en: "Christian" };
  return { bn: "N/A", en: "N/A" };
}

function generateRequestId() {
  const randHex = (len) =>
    Array.from({ length: len }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  return `knight-${randHex(8)}-${randHex(12)}-${randHex(12)}`;
}

function enToBnNumber(numStr) {
  const bnDigits = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];
  return String(numStr).replace(/\d/g, (d) => bnDigits[Number(d)]);
}

function formatDhakaDateParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka",
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  }).formatToParts(date);

  const map = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  return `${map.day}/${map.month}/${map.year}`;
}

function isAdult(dob) {
  try {
    const birth = new Date(`${dob}T00:00:00Z`);
    if (Number.isNaN(birth.getTime())) return "false";
    const now = new Date();
    let age = now.getUTCFullYear() - birth.getUTCFullYear();
    const mDiff = now.getUTCMonth() - birth.getUTCMonth();
    if (mDiff < 0 || (mDiff === 0 && now.getUTCDate() < birth.getUTCDate())) {
      age--;
    }
    return age >= 18 ? "true" : "false";
  } catch {
    return "false";
  }
}

function numberToWords(num) {
  const ones = [
    "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
    "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen",
    "Seventeen", "Eighteen", "Nineteen"
  ];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

  const n = Number(num);
  if (n < 20) return ones[n];
  if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 ? " " + ones[n % 10] : "");
  if (n < 1000) return ones[Math.floor(n / 100)] + " Hundred" + (n % 100 ? " " + numberToWords(n % 100) : "");
  if (n < 1000000) return numberToWords(Math.floor(n / 1000)) + " Thousand" + (n % 1000 ? " " + numberToWords(n % 1000) : "");
  return String(num);
}

function dobInWords(dateStr) {
  try {
    const parts = String(dateStr).split("-");
    if (parts.length !== 3) return dateStr;
    const year = parseInt(parts[0], 10);
    const monthIdx = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);
    const months = [
      "January", "February", "March", "April", "May", "June",
      "July", "August", "September", "October", "November", "December"
    ];
    const monthName = months[monthIdx] || "";
    const yearWords = numberToWords(year);
    return `${day} of ${monthName} ${yearWords}`.trim();
  } catch {
    return dateStr;
  }
}

function formatResponse(data, dobOriginal, images = []) {
  let gender = detectGender(data.personNameBn, data.personNameEn);

  if (data.gender) {
    const htmlGender = data.gender.toUpperCase().trim();
    if (htmlGender.includes("MALE") || htmlGender.includes("পুরুষ")) {
      gender = { genderBn: "পুরুষ", genderEn: "Male" };
    } else if (htmlGender.includes("FEMALE") || htmlGender.includes("নারী")) {
      gender = { genderBn: "নারী", genderEn: "Female" };
    }
  }

  const religion = determineReligion(
    data.personNameBn,
    data.personNameEn,
    data.fatherNameBn,
    data.motherNameBn
  );

  const today = formatDhakaDateParts();
  const todayBn = enToBnNumber(today);

  let dobFormatted = data.personDob || "";
  if (dobFormatted) {
    const parts = dobFormatted.split(/\s+/);
    if (parts.length === 3) {
      const day = String(parts[0]).padStart(2, "0");
      const monthMap = {
        January: "01", February: "02", March: "03", April: "04",
        May: "05", June: "06", July: "07", August: "08",
        September: "09", October: "10", November: "11", December: "12"
      };
      const month = monthMap[parts[1]] || "01";
      const year = parts[2];
      dobFormatted = `${day}/${month}/${year}`;
    }
  }

  const firstImage = images && images.length > 0 ? images[0] : null;

  return {
    code: 200,
    status: true,
    message: "তথ্য সফল ভাবে পাওয়া গেছে!!",
    data: {
      requestId: generateRequestId(),
      nameBangla: data.personNameBn,
      nameEnglish: data.personNameEn,
      genderBangla: gender.genderBn,
      genderEnglish: gender.genderEn,
      brn: data.ubrn,
      dateOfBirth: data.personDob,
      dobInWord: dobInWords(dobOriginal),
      convertedDob: dobFormatted,
      phoneNumber: data.phone,
      religionBangla: religion.bn,
      religionEnglish: religion.en,
      todayDateEnglish: today,
      todayDateBangla: todayBn,
      fatherNameBangla: data.fatherNameBn,
      fatherNameEnglish: data.fatherNameEn,
      fathersNationalityBangla: data.foreign ? "" : "বাংলাদেশি",
      fathersNationalityEnglish: data.foreign ? "" : "Bangladeshi",
      motherNameBangla: data.motherNameBn,
      motherNameEnglish: data.motherNameEn,
      mothersNationalityBangla: data.foreign ? "" : "বাংলাদেশি",
      mothersNationalityEnglish: data.foreign ? "" : "Bangladeshi",
      birthPlaceBangla: data.birthPlaceBn,
      birthPlaceEnglish: data.birthPlaceEn,
      officeId: data.officeId,
      addressBangla: data.officeAddressBn,
      addressEnglish: data.officeAddressEn,
      registerOfficeBangla: data.officeAddressBn,
      registerOfficeEnglish: data.officeAddressEn,
      registerOfficeLocationBangla: data.officeAddressBn,
      registerOfficeLocationEnglish: data.officeAddressEn,
      isAdult: isAdult(dobOriginal),
      photoUrl: firstImage ? firstImage.url : "",
      photoBase64: firstImage ? firstImage.imageBase64 : "",
      images
    }
  };
}

async function submitSearchForm(sessionCookies, token, captchaToken, ubrn, birthDate, answer) {
  const formBody = new URLSearchParams({
    __RequestVerificationToken: token,
    UBRN: ubrn,
    BirthDate: birthDate,
    CaptchaDeText: captchaToken,
    CaptchaInputText: String(answer)
  });

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30000);

  const headers = {
    "Content-Type": "application/x-www-form-urlencoded",
    "Origin": BASE_URL,
    "Referer": `${BASE_URL}/`,
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
  };
  if (sessionCookies) {
    headers.Cookie = sessionCookies;
  }

  try {
    const res = await fetch(`${BASE_URL}/UBRNVerification/Search`, {
      method: "POST",
      signal: controller.signal,
      headers,
      body: formBody.toString()
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, html: text };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function bruteForceCaptcha(sessionCookies, token, captchaToken, ubrn, birthDate) {
  const answersSet = new Set();
  for (let i = 10; i <= 90; i++) answersSet.add(i);
  [42, 50, 55, 60, 65, 70, 75, 80].forEach((n) => answersSet.add(n));
  const answers = Array.from(answersSet).sort((a, b) => a - b);

  for (const testAns of answers) {
    try {
      const res = await submitSearchForm(sessionCookies, token, captchaToken, ubrn, birthDate, testAns);
      if (res.ok && res.html) {
        const lower = res.html.toLowerCase();
        if (!lower.includes("captcha") && !lower.includes("not valid")) {
          if (lower.includes("invalid") && lower.includes("ubrn")) {
            return { error: "Invalid UBRN or DOB" };
          }
          return { html: res.html, answer: testAns };
        }
      }
    } catch {}
  }

  return null;
}

async function autoVerifyBirth(ubrn, birthDate, ocrApiKey) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const initRes = await fetch(BASE_URL, {
        method: "GET",
        headers: {
          "User-Agent": "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36"
        }
      });

      const sessionCookies = extractCookiesFromHeaders(initRes.headers);
      const html = await initRes.text();

      let token = "";
      let m = /name="__RequestVerificationToken"\s+value="([^"]+)"/i.exec(html) ||
          /__RequestVerificationToken[^>]+value="([^"]+)"/i.exec(html);
      if (m && m[1]) token = m[1];
      if (!token) {
        await sleep(1000);
        continue;
      }

      let captchaToken = "";
      m = /id="CaptchaDeText"\s+value="([^"]+)"/i.exec(html) ||
          /CaptchaDeText[^>]+value="([^"]+)"/i.exec(html);
      if (m && m[1]) captchaToken = m[1];
      if (!captchaToken) {
        await sleep(1000);
        continue;
      }

      const imgUrl = `${BASE_URL}/DefaultCaptcha/Generate?t=${encodeURIComponent(captchaToken)}`;
      const imgHeaders = {
        "Accept": "image/gif,image/png,image/*;q=0.8",
        "Referer": `${BASE_URL}/`,
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
      };
      if (sessionCookies) imgHeaders.Cookie = sessionCookies;

      const imgRes = await fetch(imgUrl, { method: "GET", headers: imgHeaders });
      if (!imgRes.ok) {
        await sleep(1000);
        continue;
      }

      const imageBuffer = await imgRes.arrayBuffer();
      if (!imageBuffer || imageBuffer.byteLength === 0) {
        await sleep(1000);
        continue;
      }

      const answer = await solveCaptchaWithOCR(imageBuffer, ocrApiKey);

      if (answer === null) {
        const bf = await bruteForceCaptcha(sessionCookies, token, captchaToken, ubrn, birthDate);
        if (bf && bf.html) {
          const images = await extractImagesFromHtml(bf.html, sessionCookies);
          return formatResponse(extractDataFromHtml(bf.html), birthDate, images);
        }
        if (bf && bf.error) {
          return { code: 400, status: false, message: bf.error };
        }
        await sleep(1000);
        continue;
      }

      const searchRes = await submitSearchForm(sessionCookies, token, captchaToken, ubrn, birthDate, answer);
      if (!searchRes.ok || !searchRes.html) {
        await sleep(1000);
        continue;
      }

      const lower = searchRes.html.toLowerCase();

      if (lower.includes("captcha") || lower.includes("not valid")) {
        const bf = await bruteForceCaptcha(sessionCookies, token, captchaToken, ubrn, birthDate);
        if (bf && bf.html) {
          const images = await extractImagesFromHtml(bf.html, sessionCookies);
          return formatResponse(extractDataFromHtml(bf.html), birthDate, images);
        }
        await sleep(1500);
        continue;
      }

      if (lower.includes("invalid") && lower.includes("ubrn")) {
        return { code: 400, status: false, message: "Invalid UBRN or DOB" };
      }

      const images = await extractImagesFromHtml(searchRes.html, sessionCookies);
      return formatResponse(extractDataFromHtml(searchRes.html), birthDate, images);
    } catch {
      await sleep(1500);
    }
  }

  return { code: 500, status: false, message: "Could not verify after 5 attempts" };
}

async function loadState(kv) {
  if (kv) {
    try {
      const saved = await kv.get(KV_STATE_KEY, { type: "json" });
      if (saved && typeof saved === "object" && typeof saved.apiEnabled === "boolean") {
        return { apiEnabled: saved.apiEnabled };
      }
    } catch {}
  }
  return { ...MEMORY_STATE };
}

async function saveState(kv, state) {
  MEMORY_STATE.apiEnabled = Boolean(state.apiEnabled);
  if (kv) {
    try {
      await kv.put(KV_STATE_KEY, JSON.stringify(MEMORY_STATE));
    } catch {}
  }
}

function renderAdminHtml(enabled, hasKv) {
  return `<!DOCTYPE html>
<html lang="bn">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Admin • ${CREDITS.Telegram}</title>
  <style>
    body { font-family: sans-serif; background: #0b0f17; color: #f1f5f9; padding: 24px; }
    .box { max-width: 420px; margin: 0 auto; background: #131b2b; padding: 20px; border-radius: 14px; border: 1px solid #24324d; }
    input, button { width: 100%; padding: 11px; margin-top: 10px; border-radius: 8px; border: none; font-size: 14px; }
    input { background: #0b0f17; color: #fff; border: 1px solid #334155; }
    button { background: #22c55e; color: #052e16; font-weight: 700; cursor: pointer; }
    .off { background: #ef4444; color: #fff; }
    .meta { font-size: 12px; color: #94a3b8; margin-top: 12px; }
  </style>
</head>
<body>
  <div class="box">
    <h3>API Control (${CREDITS.Telegram})</h3>
    <p class="meta">Owner: ${CREDITS.Api_Owner} | Dev: ${CREDITS.Developer} | Storage: ${hasKv ? "Cloudflare KV" : "Memory"}</p>
    <p>Status: <strong id="st">${enabled ? "ONLINE" : "OFFLINE"}</strong></p>
    <input type="password" id="pw" placeholder="Admin Password" />
    <button id="btn" class="${enabled ? "off" : ""}" onclick="toggle()">${enabled ? "Turn OFF API" : "Turn ON API"}</button>
    <div id="msg" class="meta"></div>
  </div>
  <script>
    async function toggle() {
      const password = document.getElementById("pw").value.trim();
      const res = await fetch("/admin/api/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-password": password },
        body: JSON.stringify({ password })
      });
      const data = await res.json();
      if (!res.ok) return alert(data.message || "Failed");
      const on = Boolean(data.apiEnabled);
      document.getElementById("st").textContent = on ? "ONLINE" : "OFFLINE";
      const btn = document.getElementById("btn");
      btn.textContent = on ? "Turn OFF API" : "Turn ON API";
      btn.className = on ? "off" : "";
      document.getElementById("msg").textContent = "Saved to " + data.storage;
    }
  </script>
</body>
</html>`;
}
