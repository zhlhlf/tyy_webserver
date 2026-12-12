import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { createHash, createHmac, publicEncrypt, constants, randomUUID, createCipheriv } from "node:crypto";

const PORT = Number(process.env.PORT || 8787);
const ROOT = process.cwd();
const PUBLIC = join(ROOT, "public");

const API = "https://api.cloud.189.cn";
const CLOUD = "https://cloud.189.cn";
const OPEN = "https://open.e.189.cn";
const UPLOAD = "https://upload.cloud.189.cn";
const APP_ID = "8025431004";
const SSK_APP_KEY = "601102120";
const TV_APP_KEY = "600100885";
const TV_APP_SECRET = "fe5734c74c2f96a38157f420b32dc995";
const TV_VERSION = "6.5.5";
const TV_CLIENT_TYPE = "FAMILY_TV";
const TV_CHANNEL_ID = "home02";
const TV_UA = "EcloudTV/6.5.5 (PJX110; unknown; home02) Android/35";
const LOGIN_ERROR_URL = "https://m.cloud.189.cn/zhuanti/2020/loginErrorPc/index.html";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml"
};

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

function mask(value) {
  if (!value) return "";
  const s = String(value);
  if (s.length <= 10) return `${s.slice(0, 2)}***`;
  return `${s.slice(0, 6)}...${s.slice(-4)}`;
}

function clientParams() {
  return "clientType=TELEPC&version=6.2&channelId=web_cloud.189.cn";
}

function tvParams() {
  return {
    clientType: TV_CLIENT_TYPE,
    version: TV_VERSION,
    channelId: TV_CHANNEL_ID,
    clientSn: "unknown",
    model: "PJX110",
    osFamily: "Android",
    osVersion: "35",
    networkAccessMode: "WIFI",
    telecomsOperator: "46011"
  };
}

function parseCookies(header = "") {
  return Object.fromEntries(header.split(";").map((part) => {
    const i = part.indexOf("=");
    if (i < 0) return null;
    const key = part.slice(0, i).trim();
    const raw = part.slice(i + 1).trim();
    try {
      return [key, decodeURIComponent(raw)];
    } catch {
      return [key, raw];
    }
  }).filter(Boolean));
}

function cookie(name, value, opts = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, "Path=/", "SameSite=Lax"];
  if (opts.httpOnly !== false) parts.push("HttpOnly");
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${opts.maxAge}`);
  return parts.join("; ");
}

function encodeToken(token) {
  return Buffer.from(JSON.stringify(token), "utf8").toString("base64url");
}

function decodeToken(req) {
  const raw = parseCookies(req.headers.cookie).tyy_token;
  if (!raw) throw httpError(401, "未登录或 Cookie 已过期");
  try {
    return JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw httpError(401, "登录 Cookie 无效，请重新登录");
  }
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw httpError(400, "请求 JSON 格式错误");
  }
}

async function readRawBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function json(res, status, data, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...headers });
  res.end(JSON.stringify(data));
}

async function fetchText(url, options = {}, jar) {
  const headers = new Headers(options.headers || {});
  if (jar) {
    const cookieHeader = jar.header();
    if (cookieHeader) headers.set("Cookie", cookieHeader);
  }
  const resp = await fetch(url, { ...options, headers, redirect: options.redirect || "follow" });
  if (jar) jar.store(resp.headers.getSetCookie?.() || resp.headers.get("set-cookie"));
  return { resp, text: await resp.text() };
}

class CookieJar {
  constructor() {
    this.map = new Map();
  }
  store(setCookie) {
    const list = Array.isArray(setCookie) ? setCookie : splitSetCookie(setCookie);
    for (const line of list) {
      const first = line.split(";")[0];
      const i = first.indexOf("=");
      if (i > 0) this.map.set(first.slice(0, i), first.slice(i + 1));
    }
  }
  header() {
    return Array.from(this.map.entries()).map(([k, v]) => `${k}=${v}`).join("; ");
  }
  names() {
    return Array.from(this.map.keys());
  }
}

async function fetchFollowWithJar(url, options = {}, jar = new CookieJar(), maxRedirects = 8) {
  let current = url;
  let resp;
  let redirects = 0;
  for (let i = 0; i <= maxRedirects; i += 1) {
    const headers = new Headers(options.headers || {});
    const cookieHeader = jar.header();
    if (cookieHeader) headers.set("Cookie", cookieHeader);
    resp = await fetch(current, { ...options, headers, redirect: "manual" });
    jar.store(resp.headers.getSetCookie?.() || resp.headers.get("set-cookie"));
    log("[cookie] step", resp.status, new URL(current).origin + new URL(current).pathname, "cookies", jar.names().join(",") || "-");
    if (![301, 302, 303, 307, 308].includes(resp.status)) break;
    const location = resp.headers.get("location");
    if (!location) break;
    current = new URL(location, current).toString();
    redirects += 1;
    if (resp.status === 303) options = { ...options, method: "GET", body: undefined };
  }
  return { resp, jar, redirects, text: resp ? await resp.text() : "" };
}

function splitSetCookie(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  const result = [];
  let start = 0;
  let inExpires = false;
  for (let i = 0; i < value.length; i += 1) {
    const chunk = value.slice(Math.max(0, i - 8), i + 1).toLowerCase();
    if (chunk.endsWith("expires=")) inExpires = true;
    if (inExpires && value[i] === ";") inExpires = false;
    if (!inExpires && value[i] === "," && /\s*[^=;,\s]+=/.test(value.slice(i + 1, i + 80))) {
      result.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  result.push(value.slice(start).trim());
  return result.filter(Boolean);
}

function parsePayload(text) {
  const normalized = text.replace(/:(\s*)(\d{15,})(\s*[,}\]])/g, ':"$2"$3');
  try {
    return JSON.parse(normalized);
  } catch {
    return text;
  }
}

async function apiRequest(method, url, body = null, headers = {}) {
  const opts = { method, headers: { Accept: "application/json;charset=UTF-8", ...headers } };
  if (body !== null) {
    if (typeof body === "string") {
      opts.body = body;
    } else {
      opts.headers["Content-Type"] ||= "application/x-www-form-urlencoded";
      opts.body = new URLSearchParams(body).toString();
    }
  }
  const resp = await fetch(url, opts);
  const text = await resp.text();
  if (!resp.ok) throw httpError(resp.status, text || `HTTP ${resp.status}`);
  return parsePayload(text);
}

function signSession(secret, sessionKey, method, url, date) {
  let requestUri = url;
  try {
    requestUri = new URL(url).pathname;
  } catch {}
  const source = `SessionKey=${sessionKey}&Operate=${method}&RequestURI=${requestUri}&Date=${date}`;
  return createHmac("sha1", secret).update(source).digest("hex").toUpperCase();
}

function md5Hex(value) {
  return createHash("md5").update(value).digest("hex").toUpperCase();
}

function uploadSliceSize(fileSize) {
  const base = 10 * 1024 * 1024;
  if (fileSize > base * 2 * 999) return Math.max(Math.ceil(fileSize / 1999 / base), 5) * base;
  if (fileSize > base * 999) return base * 2;
  return base;
}

function uploadMd5(buffer, sliceSize) {
  const chunkMd5s = [];
  for (let start = 0; start < buffer.length; start += sliceSize) {
    chunkMd5s.push(md5Hex(buffer.subarray(start, Math.min(start + sliceSize, buffer.length))));
  }
  const fileMd5 = md5Hex(buffer);
  if (!chunkMd5s.length) chunkMd5s.push(fileMd5);
  return {
    fileMd5,
    sliceMd5: chunkMd5s.length === 1 ? fileMd5 : md5Hex(chunkMd5s.join("\n")),
    chunkMd5s
  };
}

function encryptUploadParams(params, secret) {
  const text = Object.keys(params).sort().map((key) => `${key}=${params[key]}`).join("&");
  const input = Buffer.from(text, "utf8");
  const pad = 16 - (input.length % 16);
  const padded = Buffer.concat([input, Buffer.alloc(pad, pad)]);
  const cipher = createCipheriv("aes-128-ecb", Buffer.from(secret.substring(0, 16), "utf8"), null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(padded), cipher.final()]).toString("hex").toUpperCase();
}

function signUpload(token, route, params, useFamily = false) {
  const date = new Date().toUTCString();
  const sessionKey = useFamily ? token.familySessionKey : token.sessionKey;
  const secret = useFamily ? token.familySessionSecret : token.sessionSecret;
  if (!sessionKey || !secret) throw httpError(401, "褰撳墠璐﹀彿缂哄皯鍙敤 Session");
  const encrypted = encryptUploadParams(params, secret);
  const source = `SessionKey=${sessionKey}&Operate=GET&RequestURI=${route}&Date=${date}&params=${encrypted}`;
  const signature = createHmac("sha1", secret).update(source).digest("hex").toUpperCase();
  return {
    url: `${UPLOAD}${route}?params=${encrypted}&${clientParams()}`,
    headers: { Date: date, SessionKey: sessionKey, Signature: signature }
  };
}

async function signedCloud(token, method, url, body = null, useFamily = false) {
  const date = new Date().toUTCString();
  const sessionKey = useFamily ? token.familySessionKey : token.sessionKey;
  const secret = useFamily ? token.familySessionSecret : token.sessionSecret;
  if (!sessionKey || !secret) throw httpError(401, "当前账号缺少可用 Session");
  const signature = signSession(secret, sessionKey, method, url, date);
  return apiRequest(method, url, body, { Date: date, SessionKey: sessionKey, Signature: signature });
}

function rsaToHex(publicKeyBody, value) {
  const pem = `-----BEGIN PUBLIC KEY-----\n${publicKeyBody}\n-----END PUBLIC KEY-----`;
  const encrypted = publicEncrypt({ key: pem, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(value, "utf8"));
  return encrypted.toString("hex");
}

async function getLoginParams(jar) {
  log("[auth] fetch login params");
  const url = `${CLOUD}/api/portal/unifyLoginForPC.action?appId=${APP_ID}&clientType=10020&returnURL=${encodeURIComponent(LOGIN_ERROR_URL)}&timeStamp=${Date.now()}`;
  const { resp, text } = await fetchText(url, { redirect: "follow" }, jar);
  const finalUrl = resp.url || url;
  const pick = (re) => text.match(re)?.[1] || "";
  const params = {
    captchaToken: pick(/'captchaToken' value='(.+?)'/),
    lt: pick(/lt = "(.+?)"/),
    returnUrl: pick(/returnUrl = '(.+?)'/),
    paramId: pick(/paramId = "(.+?)"/),
    reqId: pick(/reqId = "(.+?)"/),
    jRsaKey: pick(/j_rsaKey" value="(.+?)"/),
    appIdFromUrl: new URL(finalUrl).searchParams.get("appId") || APP_ID
  };
  if (!params.lt || !params.paramId || !params.jRsaKey) throw httpError(502, "解析登录参数失败，可能需要验证码或接口变更");
  return params;
}

async function loginByPassword(username, password) {
  log("[auth] password login start", mask(username));
  const jar = new CookieJar();
  const p = await getLoginParams(jar);
  const body = {
    appKey: APP_ID,
    accountType: "02",
    userName: `{RSA}${rsaToHex(p.jRsaKey, username)}`,
    password: `{RSA}${rsaToHex(p.jRsaKey, password)}`,
    validateCode: "",
    captchaToken: p.captchaToken,
    returnUrl: p.returnUrl,
    mailSuffix: "@189.cn",
    dynamicCheck: "FALSE",
    clientType: "10020",
    cb_SaveName: "1",
    isOauth2: "false",
    state: "",
    paramId: p.paramId
  };
  const { text } = await fetchText(`${OPEN}/api/logbox/oauth2/loginSubmit.do`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: `${OPEN}/api/logbox/oauth2/unifyAccountLogin.do`,
      "X-Requested-With": "XMLHttpRequest",
      REQID: p.reqId,
      lt: p.lt
    },
    body: new URLSearchParams(body).toString()
  }, jar);
  const result = parsePayload(text);
  if (result.result !== 0 || !result.toUrl) throw httpError(401, result.msg || result.resultMessage || "登录失败");
  log("[auth] password login submitted, fetching session");
  const sessionUrl = `${API}/getSessionForPC.action?clientType=TELEMAC&version=1.0.0&channelId=web_cloud.189.cn&redirectURL=${encodeURIComponent(result.toUrl)}`;
  const session = parsePayload((await fetchText(sessionUrl, { headers: { Accept: "application/json;charset=UTF-8" } }, jar)).text);
  if (!session.sessionKey) throw httpError(502, "获取 Session 失败");
  log("[auth] password login success", mask(username));
  return compactToken({ ...session, cookieHeader: jar.header() || await refreshWebCookie(session.sessionKey) });
}

function hmacSha1(key, text) {
  return createHmac("sha1", key).update(text).digest("hex").toUpperCase();
}

async function tvHeaders(url, method) {
  const ts = Date.now();
  const sig = hmacSha1(TV_APP_SECRET, `AppKey=${TV_APP_KEY}&Operate=${method}&RequestURI=${new URL(url).pathname}&Timestamp=${ts}`);
  return {
    Timestamp: String(ts),
    "X-Request-ID": randomUUID(),
    AppKey: TV_APP_KEY,
    AppSignature: sig,
    "User-Agent": TV_UA,
    Accept: "application/json;charset=UTF-8"
  };
}

async function qrInit() {
  log("[qr] init");
  const path = `${API}/family/manage/getQrCodeUUID.action`;
  const url = `${path}?${new URLSearchParams(tvParams())}`;
  const data = await apiRequest("GET", url, null, await tvHeaders(path, "GET"));
  if (data.res_code && data.res_code !== 0) throw httpError(502, data.res_message || "获取二维码失败");
  if (!data.uuid) throw httpError(502, "获取二维码 UUID 失败");
  return { imageUrl: `${OPEN}/api/logbox/oauth2/image.do?uuid=${encodeURIComponent(data.uuid)}`, context: { uuid: data.uuid } };
}

async function loginFamilyMerge(accessToken) {
  log("[auth] loginFamilyMerge start", mask(accessToken));
  const path = `${API}/family/manage/loginFamilyMerge.action`;
  const url = `${path}?${new URLSearchParams({ ...tvParams(), e189AccessToken: accessToken })}`;
  const data = await apiRequest("GET", url, null, await tvHeaders(path, "GET"));
  if (!data.sessionKey) throw httpError(502, "获取扫码登录 Session 失败");
  log("[auth] loginFamilyMerge success");
  return compactToken({ ...data, accessToken });
}

async function refreshWebCookie(sessionKey) {
  if (!sessionKey) return "";
  log("[auth] refresh web cookie by sessionKey");
  for (const base of [CLOUD, "http://cloud.189.cn"]) {
    const jar = new CookieJar();
    const url = `${base}/ssoLogin.action?sessionKey=${encodeURIComponent(sessionKey)}&redirectUrl=main.action%23recycle`;
    try {
      const result = await fetchFollowWithJar(url, {
        method: "GET",
        headers: {
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
          "User-Agent": "Mozilla/5.0"
        }
      }, jar);
      const header = jar.header();
      log("[auth] web cookie refresh result", base, "status", result.resp?.status, "redirects", result.redirects, "names", jar.names().join(",") || "-");
      if (header) return header;
    } catch (err) {
      log("[auth] web cookie refresh failed", base, err.message);
    }
  }
  return "";
}

async function getSessionByAccessToken(accessToken) {
  log("[auth] getSessionForPC by access_token start", mask(accessToken));
  const jar = new CookieJar();
  const url = `${API}/getSessionForPC.action?appId=${APP_ID}&${clientParams()}&accessToken=${encodeURIComponent(accessToken)}`;
  const { text } = await fetchText(url, { headers: { Accept: "application/json;charset=UTF-8" } }, jar);
  const data = parsePayload(text);
  if (!data.sessionKey) throw httpError(401, data.errorMsg || data.res_message || "access_token 换取 Session 失败");
  log("[auth] getSessionForPC by access_token success");
  return compactToken({
    sessionKey: data.sessionKey,
    sessionSecret: data.sessionSecret,
    familySessionKey: data.familySessionKey,
    familySessionSecret: data.familySessionSecret,
    accessToken: data.accessToken || accessToken,
    refreshToken: data.refreshToken,
    cookieHeader: jar.header() || await refreshWebCookie(data.sessionKey)
  });
}

async function loginByAccessToken(accessToken) {
  try {
    return await getSessionByAccessToken(accessToken);
  } catch (err) {
    log("[auth] getSessionForPC failed, fallback loginFamilyMerge", err.message);
    return loginFamilyMerge(accessToken);
  }
}

async function qrPoll(context) {
  log("[qr] poll", mask(context?.uuid));
  const path = `${API}/family/manage/qrcodeLoginResult.action`;
  const url = `${path}?${new URLSearchParams({ ...tvParams(), uuid: context?.uuid || "" })}`;
  const resp = await fetch(url, { method: "GET", headers: await tvHeaders(path, "GET") });
  const data = parsePayload(await resp.text());
  if (data.res_code && data.res_code !== 0) {
    if (data.res_code === "QrCodeRollLoginFail") return { status: -1, code: data.res_code };
    return { status: data.res_code, code: data.res_code, message: data.res_message };
  }
  if (!resp.ok) throw httpError(resp.status, typeof data === "string" ? data : JSON.stringify(data));
  if (!data.accessToken) return { status: -1 };
  log("[qr] confirmed, exchanging token");
  return { status: 0, token: await loginByAccessToken(data.accessToken) };
}

function qrStatusText(status) {
  const map = {
    "-1": "等待扫码",
    QrCodeRollLoginFail: "等待扫码",
    0: "登录成功",
    1: "等待确认",
    2: "二维码已过期",
    3: "已取消",
    4: "等待扫码"
  };
  return map[String(status)] || `扫码状态：${status}`;
}

function compactToken(t) {
  return {
    sessionKey: t.sessionKey,
    sessionSecret: t.sessionSecret,
    familySessionKey: t.familySessionKey,
    familySessionSecret: t.familySessionSecret,
    accessToken: t.accessToken,
    refreshToken: t.refreshToken,
    cookieHeader: t.cookieHeader
  };
}

function isIpSessionError(err) {
  const text = String(err?.message || "");
  return text.includes("InvalidSessionKey") && text.includes("check ip error");
}

async function ensureWebCookie(token) {
  if (token.cookieHeader) return token.cookieHeader;
  return refreshWebCookie(token.sessionKey);
}

async function getUserInfo(token) {
  const url = `${API}/getUserInfoExt.action?${clientParams()}`;
  const info = await signedCloud(token, "GET", url);
  if (info.errorCode) throw httpError(400, `${info.errorCode}: ${info.errorMsg || ""}`);
  if (info.res_code !== 0) throw httpError(502, info.errorMsg || "获取用户信息失败");
  const size = await apiRequest("GET", `${CLOUD}/api/portal/getUserSizeInfo.action?sessionKey=${encodeURIComponent(token.sessionKey)}`);
  const personal = size.cloudCapacityInfo || {};
  const family = size.familyCapacityInfo || {};
  const account = info.domainSpaceAccount || "";
  return {
    userName: account.replace(/@189\.cn$/, ""),
    userAccount: account,
    nickname: info.nickname || "",
    totalSize: size.totalSize || 0,
    personalUsedSize: personal.usedSize || 0,
    personalTotalSize: personal.totalSize || 0,
    familyUsedSize: family.usedSize || 0,
    familyTotalSize: family.totalSize || 0
  };
}

function isActiveVip(vip) {
  if (!vip || typeof vip !== "object") return false;
  if (vip.status !== undefined && Number(vip.status) !== 1) return false;
  const endTime = Number(vip.endTime || 0);
  if (!endTime) return true;
  const endTimeMs = endTime < 1e12 ? endTime * 1000 : endTime;
  return endTimeMs > Date.now();
}

async function queryUserLogo(token) {
  if (!token?.sessionKey) throw httpError(401, "当前账号缺少可用 Session");
  const url = `${CLOUD}/api/order/queryUserLogo.action?sessionKey=${encodeURIComponent(token.sessionKey)}`;
  const payload = await apiRequest("GET", url);
  if (payload.errorCode && payload.errorCode !== "success") {
    throw httpError(502, payload.errorMsg || payload.msg || "查询会员信息失败");
  }
  if (payload.status !== undefined && Number(payload.status) !== 200) {
    throw httpError(502, payload.msg || "查询会员信息失败");
  }

  const data = payload.data || {};
  const vipInfoList = Array.isArray(data.vipInfoList) ? data.vipInfoList : [];
  const activeVip = vipInfoList.find(isActiveVip) || null;
  return {
    checked: true,
    isMember: Boolean(activeVip),
    member: activeVip ? {
      name: activeVip.vipCenter || activeVip.myPlace || activeVip.saleProdType || "会员",
      level: Number(activeVip.memberLevel || 0),
      expireTime: Number(activeVip.endTime || 0),
      expireText: activeVip.endTimeView || "",
      autoRenew: Number(activeVip.autoRenew || 0),
      status: Number(activeVip.status || 0)
    } : null,
    vipInfoList,
    logoUrlList: Array.isArray(data.logoUrlList) ? data.logoUrlList : [],
    defaultMsg: data.defaultMsg || ""
  };
}

async function getMembership(token) {
  try {
    return await queryUserLogo(token);
  } catch (err) {
    log("[member] query failed", err.message);
    return {
      checked: false,
      isMember: false,
      member: null,
      vipInfoList: [],
      logoUrlList: [],
      defaultMsg: "",
      error: err.message
    };
  }
}

async function getFamilyList(token) {
  const url = `${API}/family/manage/getFamilyList.action?${clientParams()}`;
  const data = await signedCloud(token, "GET", url, null, true);
  return { familyList: data.familyInfoResp || [] };
}

function parseContentDisposition(value = "") {
  const result = {};
  for (const part of value.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const key = part.slice(0, i).trim().toLowerCase();
    let val = part.slice(i + 1).trim();
    if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
    result[key] = val;
  }
  return result;
}

async function readMultipart(req) {
  const type = req.headers["content-type"] || "";
  const boundary = type.match(/boundary=(?:"([^"]+)"|([^;]+))/)?.[1] || type.match(/boundary=(?:"([^"]+)"|([^;]+))/)?.[2];
  if (!boundary) throw httpError(400, "缺少 multipart boundary");
  const body = await readRawBody(req);
  const marker = Buffer.from(`--${boundary}`);
  const fields = {};
  const files = [];
  let pos = body.indexOf(marker);
  while (pos >= 0) {
    let start = pos + marker.length;
    if (body[start] === 45 && body[start + 1] === 45) break;
    if (body[start] === 13 && body[start + 1] === 10) start += 2;
    const next = body.indexOf(marker, start);
    if (next < 0) break;
    let part = body.subarray(start, next);
    if (part.length >= 2 && part[part.length - 2] === 13 && part[part.length - 1] === 10) part = part.subarray(0, part.length - 2);
    const headerEnd = part.indexOf(Buffer.from("\r\n\r\n"));
    if (headerEnd >= 0) {
      const headerText = part.subarray(0, headerEnd).toString("utf8");
      const data = part.subarray(headerEnd + 4);
      const headers = Object.fromEntries(headerText.split("\r\n").map((line) => {
        const i = line.indexOf(":");
        return i > 0 ? [line.slice(0, i).toLowerCase(), line.slice(i + 1).trim()] : null;
      }).filter(Boolean));
      const disp = parseContentDisposition(headers["content-disposition"]);
      if (disp.filename !== undefined) {
        files.push({ name: disp.name, filename: disp.filename, contentType: headers["content-type"] || "application/octet-stream", data });
      } else if (disp.name) {
        fields[disp.name] = data.toString("utf8");
      }
    }
    pos = next;
  }
  return { fields, files };
}

async function uploadRequest(token, route, params, useFamily = false) {
  const { url, headers } = signUpload(token, route, params, useFamily);
  const data = await apiRequest("GET", url, null, headers);
  if (data.code && data.code !== "SUCCESS") {
    if (data.code === "UserDayFlowOverLimited") throw httpError(400, "上传流量超限");
    if (data.code === "InsufficientStorageSpace") throw httpError(400, "空间不足");
    throw httpError(400, data.msg || data.message || data.code);
  }
  return data.data || data;
}

async function initMultiUpload(token, params) {
  const useFamily = Boolean(params.familyId);
  const body = {
    parentFolderId: useFamily && params.parentFolderId === "-11" ? "" : params.parentFolderId,
    fileName: encodeURIComponent(params.fileName),
    fileSize: String(params.fileSize),
    sliceSize: String(params.sliceSize)
  };
  if (params.lazyCheck) {
    body.lazyCheck = "1";
  } else if (params.fileMd5 && params.sliceMd5) {
    body.fileMd5 = params.fileMd5;
    body.sliceMd5 = params.sliceMd5;
  }
  if (useFamily) body.familyId = String(params.familyId);
  return uploadRequest(token, useFamily ? "/family/initMultiUpload" : "/person/initMultiUpload", body, useFamily);
}

async function checkTransSecond(token, params) {
  const useFamily = Boolean(params.familyId);
  const body = { uploadFileId: params.uploadFileId, fileMd5: params.fileMd5, sliceMd5: params.sliceMd5 };
  if (useFamily) body.familyId = String(params.familyId);
  return uploadRequest(token, useFamily ? "/family/checkTransSecond" : "/person/checkTransSecond", body, useFamily);
}

async function getMultiUploadUrl(token, params) {
  const useFamily = Boolean(params.familyId);
  const partMd5Bytes = Buffer.from(params.partMd5.match(/.{2}/g).map((hex) => parseInt(hex, 16)));
  const body = {
    uploadFileId: params.uploadFileId,
    partInfo: `${params.partNumber}-${partMd5Bytes.toString("base64")}`
  };
  if (useFamily) body.familyId = String(params.familyId);
  const data = await uploadRequest(token, useFamily ? "/family/getMultiUploadUrls" : "/person/getMultiUploadUrls", body, useFamily);
  const item = data.uploadUrls?.[`partNumber_${params.partNumber}`];
  if (!item?.requestURL) throw httpError(502, "获取上传 URL 失败");
  const requestHeader = {};
  if (item.requestHeader) {
    for (const header of item.requestHeader.split("&")) {
      const i = header.indexOf("=");
      if (i > 0) requestHeader[header.slice(0, i)] = header.slice(i + 1);
    }
  }
  return { requestURL: item.requestURL, requestHeader };
}

async function putUploadPart(requestURL, requestHeader, data) {
  const resp = await fetch(requestURL, { method: "PUT", headers: requestHeader, body: data });
  if (!resp.ok) throw httpError(502, `分块上传失败: ${resp.status} - ${await resp.text()}`);
}

async function commitMultiUpload(token, params) {
  const useFamily = Boolean(params.familyId);
  const body = { uploadFileId: params.uploadFileId, fileMd5: params.fileMd5, sliceMd5: params.sliceMd5 };
  if (params.lazyCheck) body.lazyCheck = "1";
  if (useFamily) body.familyId = String(params.familyId);
  return uploadRequest(token, useFamily ? "/family/commitMultiUploadFile" : "/person/commitMultiUploadFile", body, useFamily);
}

async function uploadFile(token, fields, file) {
  if (!file) throw httpError(400, "缺少上传文件");
  const familyId = Number(fields.familyId || 0);
  const parentFolderId = fields.parentFolderId || "-11";
  const fileName = fields.fileName || file.filename;
  const sliceSize = uploadSliceSize(file.data.length);
  const md5 = uploadMd5(file.data, sliceSize);
  const multiPart = md5.chunkMd5s.length > 1;
  const init = await initMultiUpload(token, {
    familyId,
    parentFolderId,
    fileName,
    fileSize: file.data.length,
    sliceSize,
    fileMd5: multiPart ? undefined : md5.fileMd5,
    sliceMd5: multiPart ? undefined : md5.sliceMd5,
    lazyCheck: multiPart
  });
  const uploadFileId = init.uploadFileId;
  if (!uploadFileId) throw httpError(502, "初始化上传失败");
  let instantUpload = init.fileDataExists === 1;
  if (multiPart && !instantUpload) {
    const second = await checkTransSecond(token, { familyId, uploadFileId, fileMd5: md5.fileMd5, sliceMd5: md5.sliceMd5 });
    instantUpload = second.fileDataExists === 1;
  }
  if (!instantUpload) {
    for (let index = 0; index < md5.chunkMd5s.length; index += 1) {
      const partNumber = index + 1;
      const uploadUrl = await getMultiUploadUrl(token, { familyId, uploadFileId, partNumber, partMd5: md5.chunkMd5s[index] });
      const start = index * sliceSize;
      await putUploadPart(uploadUrl.requestURL, uploadUrl.requestHeader, file.data.subarray(start, Math.min(start + sliceSize, file.data.length)));
      log("[upload] part", partNumber, "/", md5.chunkMd5s.length, fileName);
    }
  }
  const result = await commitMultiUpload(token, {
    familyId,
    uploadFileId,
    fileMd5: md5.fileMd5,
    sliceMd5: md5.sliceMd5,
    lazyCheck: multiPart
  });
  return { ok: true, instantUpload, uploadFileId, result };
}

async function listFiles(token, params) {
  const familyId = Number(params.familyId || 0);
  const folderId = params.fileId || params.folderId || "-11";
  const pageNum = Number(params.pageNum || 1);
  const pageSize = Number(params.pageSize || 200);
  const descending = (params.orderSort || "ASC") === "DESC";
  let url;
  if (familyId > 0) {
    url = `${API}/family/file/listFiles.action?folderId=${folderId === "-11" ? "" : folderId}&familyId=${familyId}&fileType=0&iconOption=5&mediaAttr=0&orderBy=1&descending=${descending}&pageNum=${pageNum}&pageSize=${pageSize}&${clientParams()}`;
  } else {
    url = `${API}/listFiles.action?folderId=${folderId}&recursive=0&fileType=0&iconOption=5&mediaAttr=0&orderBy=${params.orderBy || "filename"}&descending=${descending}&pageNum=${pageNum}&pageSize=${pageSize}&${clientParams()}`;
  }
  const data = await signedCloud(token, "GET", url, null, familyId > 0);
  const folders = data.fileListAO?.folderList || data.fileList?.folder || [];
  const files = data.fileListAO?.fileList || data.fileList?.file || [];
  const normalizeList = (v) => Array.isArray(v) ? v : v ? [v] : [];
  const fileList = [
    ...normalizeList(folders).map((f) => ({ fileId: String(f.id), parentId: String(f.parentId || folderId), fileName: f.name, fileSize: f.fileListSize || 0, isFolder: true, lastOpTime: f.lastOpTime, icon: f.icon })),
    ...normalizeList(files).map((f) => ({ fileId: String(f.id), parentId: String(f.parentId || folderId), fileName: f.name, fileSize: f.size || 0, fileMd5: f.md5, isFolder: false, lastOpTime: f.lastOpTime, icon: f.icon }))
  ];
  return { count: Number(data.fileListAO?.count || data.fileList?.count || fileList.length), fileList };
}

async function mkdir(token, body) {
  const familyId = Number(body.familyId || 0);
  const parent = body.parentFolderId || body.folderId || "-11";
  const name = encodeURIComponent(body.folderName || body.name || "新建文件夹");
  const url = familyId > 0
    ? `${API}/family/file/createFolder.action?familyId=${familyId}&parentId=${parent === "-11" ? "" : parent}&folderName=${name}&relativePath=&${clientParams()}`
    : `${API}/createFolder.action?parentFolderId=${parent}&folderName=${name}&relativePath=&${clientParams()}`;
  return signedCloud(token, "POST", url, null, familyId > 0);
}

async function renameFile(token, body) {
  const familyId = Number(body.familyId || 0);
  const name = encodeURIComponent(body.newName);
  const url = familyId > 0
    ? `${API}/family/file/renameFile.action?familyId=${familyId}&fileId=${body.fileId}&destFileName=${name}&${clientParams()}`
    : `${API}/renameFile.action?fileId=${body.fileId}&destFileName=${name}&${clientParams()}`;
  return signedCloud(token, "POST", url, null, familyId > 0);
}

async function deleteFiles(token, body) {
  const familyId = Number(body.familyId || 0);
  const items = body.taskInfos || body.items || [];
  if (familyId > 0) {
    return batchTask(token, "DELETE", items, familyId);
  }
  const ids = items.map((x) => x.fileId || x.id || x).join(";");
  const url = `${API}/batchDeleteFile.action?fileIdList=${ids}&${clientParams()}`;
  await signedCloud(token, "POST", url);
  return true;
}

async function batchTask(token, type, taskInfos, familyId = 0) {
  const url = `${API}/batch/createBatchTask.action`;
  const body = { type, taskInfos: JSON.stringify(taskInfos), clientType: "TELEPC", version: "6.2", channelId: "web_cloud.189.cn" };
  if (familyId) body.familyId = String(familyId);
  const data = await signedCloud(token, "POST", url, body, familyId > 0);
  return data.taskId ? { taskId: data.taskId } : true;
}

async function recycleList(token, query) {
  const pageNum = Number(query.pageNum || 1);
  const pageSize = Number(query.pageSize || 100);
  const familyId = Number(query.familyId || 0);
  const search = new URLSearchParams({
    noCache: String(Math.random()),
    pageNum: String(pageNum),
    pageSize: String(pageSize),
    iconOption: "1",
    family: familyId > 0 ? "true" : "false",
    sessionKey: token.sessionKey
  });
  if (familyId > 0) search.set("familyId", String(familyId));
  const url = `${CLOUD}/api/portal/listRecycleBinFilesV3.action?${search}`;
  log("[recycle] list url", url.replace(/sessionKey=[^&]+/, "sessionKey=***"));
  const data = await apiRequest("GET", url, null, { Accept: "application/json;charset=UTF-8" });
  const folders = (data.folderList || []).map((f) => ({ ...f, fileId: String(f.id || f.fileId), fileName: f.name || f.fileName, isFolder: true, size: 0 }));
  const files = (data.fileList || []).map((f) => ({ ...f, fileId: String(f.id || f.fileId), fileName: f.name || f.fileName, isFolder: false }));
  return { ...data, fileList: [...folders, ...files] };
}

async function recycleClear(token, body) {
  const familyId = Number(body.familyId || 0);
  return batchTask(token, "EMPTY_RECYCLE", [], familyId);
}

async function recycleDelete(token, body) {
  const familyId = Number(body.familyId || 0);
  const taskInfos = body.taskInfos || body.items || [];
  const payload = { type: "CLEAR_RECYCLE", taskInfos: JSON.stringify(taskInfos) };
  if (familyId > 0) payload.familyId = String(familyId);
  const webCookie = await ensureWebCookie(token);
  if (!webCookie) throw httpError(401, "回收站接口换取网页登录 Cookie 失败");
  const data = await apiRequest("POST", `${CLOUD}/api/open/batch/createBatchTask.action`, payload, { Cookie: webCookie });
  if (data.res_code && data.res_code !== 0) throw httpError(502, data.res_message || "彻底删除失败");
  return { taskId: data.taskId || "" };
}

async function recycleRestore(token, body) {
  const taskInfos = body.taskInfos || body.items || [];
  const webCookie = await ensureWebCookie(token);
  if (!webCookie) throw httpError(401, "回收站接口换取网页登录 Cookie 失败");
  const data = await apiRequest("POST", `${CLOUD}/api/open/batch/createBatchTask.action`, {
    type: "RESTORE",
    taskInfos: JSON.stringify(taskInfos)
  }, { Cookie: webCookie });
  if (data.res_code && data.res_code !== 0) throw httpError(502, data.res_message || "还原失败");
  return { taskId: data.taskId || "" };
}

async function recycleTaskStatus(type, taskId) {
  const data = await apiRequest("POST", `${CLOUD}/api/open/batch/checkBatchTask.action`, { type, taskId });
  if (data.res_code && data.res_code !== 0) throw httpError(502, data.res_message || "查询回收站任务失败");
  return data;
}

async function downloadUrl(token, query) {
  const familyId = Number(query.familyId || 0);
  const url = familyId > 0
    ? `${API}/family/file/getFileDownloadUrl.action?familyId=${familyId}&fileId=${query.fileId}&${clientParams()}`
    : `${API}/getFileDownloadUrl.action?fileId=${query.fileId}&dt=1&flag=1&${clientParams()}${query.shareId ? `&shareId=${query.shareId}` : ""}`;
  const data = await signedCloud(token, "GET", url, null, familyId > 0);
  const value = data.fileDownloadUrl || data;
  return typeof value === "string" ? value.replace(/&amp;/g, "&") : value;
}

async function previewText(token, query) {
  const fileName = query.fileName || "";
  const url = await downloadUrl(token, query);
  const resp = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0",
      Accept: "text/plain,text/*,*/*"
    }
  });
  if (!resp.ok) throw httpError(resp.status, `预览下载失败：${resp.status}`);
  const limit = 1024 * 1024;
  const reader = resp.body.getReader();
  const chunks = [];
  let size = 0;
  let truncated = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length > limit) {
      chunks.push(value.slice(0, limit - size));
      truncated = true;
      break;
    }
    chunks.push(value);
    size += value.length;
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(Buffer.concat(chunks));
  let body = text;
  if (String(fileName).toLowerCase().endsWith(".json")) {
    try {
      body = JSON.stringify(JSON.parse(text), null, 2);
    } catch {}
  }
  return { fileName, text: body, truncated };
}

async function createShare(token, body) {
  const expire = body.expiredTime || 2099;
  const url = body.public
    ? `${CLOUD}/v2/createOutLinkShare.action?fileId=${body.fileId}&expireTime=${expire}&withAccessCode=1`
    : `${CLOUD}/api/open/share/createShareLink.action?fileId=${body.fileId}&expireTime=${expire}&shareType=3`;
  const data = await apiRequest("GET", url);
  if (data.errorCode || data.errorVO?.errorCode) throw httpError(502, data.errorMsg || data.errorVO?.errorMsg || "创建分享失败");
  if (data.shareLinkList?.length) {
    const s = data.shareLinkList[0];
    return { accessCode: s.accessCode, shortShareUrl: s.url || s.accessUrl, shareId: s.shareId };
  }
  return { shareId: data.shareId, shortShareUrl: data.shortShareUrl };
}

async function getShareInfo(body) {
  let code = body.shareCode || body.code || "";
  if (body.accessCode) code = `${code}（访问码：${body.accessCode}）`;
  const url = `${CLOUD}/api/open/share/getShareInfoByCode.action?shareCode=${encodeURIComponent(code)}`;
  const data = await apiRequest("GET", url);
  if (data.res_code && data.res_code !== 0) {
    if (["ShareAuditWaiting", "ShareNotFound", "ShareAuditNotPass"].includes(data.res_code)) return data;
    throw httpError(502, data.res_message || data.res_code || "获取分享信息失败");
  }
  return data;
}

async function listShareDir(query) {
  const shareInfo = JSON.parse(query.shareInfo || "{}");
  const accessCode = query.accessCode || "";
  const folderId = query.folderId || "";
  const pageNum = Number(query.pageNum || 1);
  const pageSize = Number(query.pageSize || 100);
  const fileId = folderId || shareInfo.fileId;
  const isFolder = shareInfo.isFolder;
  const url = isFolder
    ? `${CLOUD}/api/open/share/listShareDir.action?pageNum=${pageNum}&pageSize=${pageSize}&fileId=${fileId}&shareDirFileId=${fileId}&isFolder=true&shareId=${shareInfo.shareId}&shareMode=${shareInfo.shareMode}&iconOption=5&orderBy=lastOpTime&descending=true&accessCode=${accessCode}`
    : `${CLOUD}/api/open/share/listShareDir.action?fileId=${shareInfo.fileId}&shareId=${shareInfo.shareId}&shareMode=${shareInfo.shareMode}&isFolder=false&iconOption=5&pageNum=1&pageSize=10&accessCode=${accessCode}`;
  const data = await apiRequest("GET", url);
  if (data.res_code && data.res_code !== 0) throw httpError(502, data.res_message || data.res_code || "获取分享内容失败");
  const ao = data.fileListAO || {};
  const folders = (ao.folderList || []).map((f) => ({ fileId: String(f.id), fileName: f.name, fileSize: 0, isFolder: true, lastOpTime: f.lastOpTime, icon: f.icon }));
  const files = (ao.fileList || []).map((f) => ({ fileId: String(f.id), fileName: f.name, fileSize: f.size || 0, isFolder: false, lastOpTime: f.lastOpTime, md5: f.md5, icon: f.icon }));
  return { fileList: [...folders, ...files], count: ao.count || folders.length + files.length, expireTime: data.expireTime, expireType: data.expireType };
}

async function saveShareFiles(body) {
  const shareInfo = body.shareInfo || {};
  const fileList = body.fileList || [];
  const taskInfos = fileList.map((f) => ({ fileId: f.fileId, fileName: f.fileName, isFolder: f.isFolder ? 1 : 0 }));
  const data = await apiRequest("POST", `${CLOUD}/api/open/batch/createBatchTask.action`, {
    type: "SHARE_SAVE",
    taskInfos: JSON.stringify(taskInfos),
    targetFolderId: body.targetFolderId || "-11",
    shareId: String(shareInfo.shareId)
  });
  if (data.res_code && data.res_code !== 0) throw httpError(502, data.res_message || "转存失败");
  return { taskId: data.taskId || "" };
}

async function userSign(token) {
  const url = `${CLOUD}/mkt/userSign.action?sessionKey=${encodeURIComponent(token.sessionKey)}`;
  return apiRequest("GET", url);
}

async function listGrow(token) {
  const url = `${CLOUD}/api/portal/listGrow.action?sessionKey=${encodeURIComponent(token.sessionKey)}`;
  return apiRequest("GET", url);
}

async function routeApi(req, res, path, query) {
  if (path === "/api/login" && req.method === "POST") {
    const body = await readBody(req);
    const token = await loginByPassword(body.username, body.password);
    return json(res, 200, { ok: true, token: encodeToken(token) }, { "Set-Cookie": cookie("tyy_token", encodeToken(token), { maxAge: 60 * 60 * 24 * 14 }) });
  }
  if (path === "/api/login/access-token" && req.method === "POST") {
    const body = await readBody(req);
    const accessToken = body.accessToken || body.access_token || body.token;
    if (!accessToken) throw httpError(400, "缺少 accessToken");
    const token = await loginByAccessToken(accessToken);
    return json(res, 200, { ok: true, token: encodeToken(token) }, { "Set-Cookie": cookie("tyy_token", encodeToken(token), { maxAge: 60 * 60 * 24 * 14 }) });
  }
  if (path === "/api/session/switch" && req.method === "POST") {
    const body = await readBody(req);
    if (!body.token) throw httpError(400, "缺少 token");
    return json(res, 200, { ok: true }, { "Set-Cookie": cookie("tyy_token", body.token, { maxAge: 60 * 60 * 24 * 14 }) });
  }
  if (path === "/api/logout" && req.method === "POST") {
    return json(res, 200, { ok: true }, { "Set-Cookie": cookie("tyy_token", "", { maxAge: 0 }) });
  }
  if (path === "/api/qr/init" && req.method === "POST") return json(res, 200, await qrInit());
  if (path === "/api/qr/poll" && req.method === "POST") {
    const result = await qrPoll((await readBody(req)).context);
    const encoded = result.token ? encodeToken(result.token) : "";
    const headers = encoded ? { "Set-Cookie": cookie("tyy_token", encoded, { maxAge: 60 * 60 * 24 * 14 }) } : {};
    if (result.token) result.token = encoded;
    result.message = qrStatusText(result.status);
    return json(res, 200, result, headers);
  }

  const token = decodeToken(req);
  if (path === "/api/me" && req.method === "GET") {
    try {
      const [info, membership] = await Promise.all([getUserInfo(token), getMembership(token)]);
      return json(res, 200, { ...info, isMember: membership.isMember, member: membership.member, membership });
    } catch (err) {
      if (!isIpSessionError(err) || !token.accessToken) throw err;
      log("[auth] session ip check failed, refreshing by access_token");
      const refreshed = await loginByAccessToken(token.accessToken);
      const [info, membership] = await Promise.all([getUserInfo(refreshed), getMembership(refreshed)]);
      return json(res, 200, { ...info, isMember: membership.isMember, member: membership.member, membership }, {
        "Set-Cookie": cookie("tyy_token", encodeToken(refreshed), { maxAge: 60 * 60 * 24 * 14 })
      });
    }
  }
  if (path === "/api/member" && req.method === "GET") return json(res, 200, await queryUserLogo(token));
  if (path === "/api/families" && req.method === "GET") return json(res, 200, await getFamilyList(token));
  if (path === "/api/files" && req.method === "GET") return json(res, 200, await listFiles(token, Object.fromEntries(query)));
  if (path === "/api/mkdir" && req.method === "POST") return json(res, 200, await mkdir(token, await readBody(req)));
  if (path === "/api/rename" && req.method === "POST") return json(res, 200, await renameFile(token, await readBody(req)));
  if (path === "/api/delete" && req.method === "POST") return json(res, 200, await deleteFiles(token, await readBody(req)));
  if (path === "/api/upload" && req.method === "POST") {
    const form = await readMultipart(req);
    return json(res, 200, await uploadFile(token, form.fields, form.files.find((file) => file.name === "file") || form.files[0]));
  }
  if (path === "/api/recycle" && req.method === "GET") return json(res, 200, await recycleList(token, Object.fromEntries(query)));
  if (path === "/api/recycle/clear" && req.method === "POST") return json(res, 200, await recycleClear(token, await readBody(req)));
  if (path === "/api/recycle/delete" && req.method === "POST") return json(res, 200, await recycleDelete(token, await readBody(req)));
  if (path === "/api/recycle/restore" && req.method === "POST") return json(res, 200, await recycleRestore(token, await readBody(req)));
  if (path === "/api/recycle/task" && req.method === "GET") return json(res, 200, await recycleTaskStatus(query.get("type"), query.get("taskId")));
  if (path === "/api/download" && req.method === "GET") return json(res, 200, { url: await downloadUrl(token, Object.fromEntries(query)) });
  if (path === "/api/preview" && req.method === "GET") return json(res, 200, await previewText(token, Object.fromEntries(query)));
  if (path === "/api/share" && req.method === "POST") return json(res, 200, await createShare(token, await readBody(req)));
  if (path === "/api/share/info" && req.method === "POST") return json(res, 200, await getShareInfo(await readBody(req)));
  if (path === "/api/share/list" && req.method === "GET") return json(res, 200, await listShareDir(Object.fromEntries(query)));
  if (path === "/api/share/save" && req.method === "POST") return json(res, 200, await saveShareFiles(await readBody(req)));
  if (path === "/api/sign" && req.method === "POST") return json(res, 200, await userSign(token));
  if (path === "/api/grow" && req.method === "GET") return json(res, 200, await listGrow(token));
  throw httpError(404, "接口不存在");
}


async function routeStatic(req, res, pathname) {
  const safe = normalize(pathname === "/" ? "/index.html" : pathname).replace(/^(\.\.[/\\])+/, "");
  const file = join(PUBLIC, safe);
  if (!file.startsWith(PUBLIC)) throw httpError(403, "禁止访问");
  const data = await readFile(file);
  res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
  res.end(data);
}

createServer(async (req, res) => {
  const started = Date.now();
  const reqId = randomUUID().slice(0, 8);
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    log(`[${reqId}] ->`, req.method, url.pathname);
    if (url.pathname.startsWith("/api/")) await routeApi(req, res, url.pathname, url.searchParams);
    else await routeStatic(req, res, decodeURIComponent(url.pathname));
    log(`[${reqId}] <-`, req.method, url.pathname, res.statusCode, `${Date.now() - started}ms`);
  } catch (err) {
    const status = err.status || 500;
    log(`[${reqId}] !!`, req.method, req.url, status, err.message);
    json(res, status, { error: err.message || "服务器错误" });
  }
}).listen(PORT, () => {
  log(`TYTY local server listening on http://localhost:${PORT}`);
});
