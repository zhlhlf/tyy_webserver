const state = {
  me: null,
  token: "",
  familyId: 0,
  recycleFamilyId: 0,
  stack: [{ id: "-11", name: "根目录" }],
  files: [],
  recycleFiles: [],
  growRecords: [],
  shareInfo: null,
  shareFiles: [],
};

const $ = (id) => document.getElementById(id);
const previewExts = new Set([
  "txt",
  "md",
  "markdown",
  "json",
  "js",
  "css",
  "html",
  "htm",
  "xml",
  "csv",
  "log",
  "ini",
  "conf",
  "yaml",
  "yml",
  "sql",
  "sh",
  "bat",
  "ps1",
  "py",
  "java",
  "go",
  "rs",
  "ts",
  "tsx",
  "jsx",
  "vue",
]);
const videoExts = new Set([
  "mp4",
  "webm",
  "ogg",
  "ogv",
  "mov",
  "m4v",
  "mkv",
  "avi",
  "flv",
  "wmv",
  "ts",
  "m2ts",
]);
const audioExts = new Set([
  "mp3",
  "flac",
  "wav",
  "m4a",
  "aac",
  "ogg",
  "oga",
  "opus",
  "wma",
  "ape",
]);
let currentVideoUrl = "";
let audioDrag = null;

async function api(url, opts = {}) {
  const headers = opts.body instanceof FormData
    ? { ...(opts.headers || {}) }
    : { "Content-Type": "application/json", ...(opts.headers || {}) };
  const res = await fetch(url, {
    ...opts,
    credentials: "include",
    headers,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "请求失败");
  return data;
}

function toast(message) {
  $("toast").textContent = message;
  $("toast").classList.remove("hidden");
  setTimeout(() => $("toast").classList.add("hidden"), 2600);
}

function fmt(value) {
  let n = Number(value || 0);
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${n.toFixed(i ? 1 : 0)} ${units[i]}`;
}

function escapeHtml(value) {
  return String(value || "").replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c],
  );
}

function currentFolder() {
  return state.stack[state.stack.length - 1].id;
}

function extOf(name) {
  return String(name || "")
    .split(".")
    .pop()
    .toLowerCase();
}

function canPreview(file) {
  return !file.isFolder && previewExts.has(extOf(file.fileName));
}

function canVideoPreview(file) {
  return !file.isFolder && videoExts.has(extOf(file.fileName));
}

function canAudioPreview(file) {
  return !file.isFolder && audioExts.has(extOf(file.fileName));
}

function accounts() {
  return JSON.parse(localStorage.getItem("tyy_accounts") || "[]");
}

function setAccounts(list) {
  localStorage.setItem("tyy_accounts", JSON.stringify(list.slice(0, 12)));
}

function rememberAccount(token) {
  if (!token || !state.me) return;
  const id = state.me.userName || state.me.nickname || Date.now().toString();
  const label = state.me.nickname || state.me.userName || "天翼账号";
  const next = [
    {
      id,
      label,
      token,
      personal: `${fmt(state.me.personalUsedSize)} / ${fmt(state.me.personalTotalSize)}`,
      family: `${fmt(state.me.familyUsedSize)} / ${fmt(state.me.familyTotalSize)}`,
      ts: Date.now(),
    },
    ...accounts().filter((a) => a.id !== id),
  ];
  setAccounts(next);
  renderAccountMenus();
}

function removeAccount(id) {
  setAccounts(accounts().filter((a) => a.id !== id));
  renderAccountMenus();
}

function accountButton(a, compact = false) {
  return `
    <button class="${compact ? "saved-account" : "account-item"}" data-switch-account="${escapeHtml(a.id)}">
      <span class="account-item-main">
        <strong>${escapeHtml(a.label)}</strong>
      </span>
      <span class="account-remove" data-remove-account="${escapeHtml(a.id)}">×</span>
    </button>`;
}

function renderAccountMenus() {
  const list = accounts();
  $("accountMenu").innerHTML = `
    <button class="account-item primary" data-add-account="1"><span>添加账号</span></button>
    <button class="account-item" data-logout-account="1"><span>退出登录</span></button>
    ${list.length ? list.map((a) => accountButton(a)).join("") : `<div class="account-size">暂无已保存账号</div>`}`;
  $("loginAccountList").innerHTML = list.length
    ? list.map((a) => accountButton(a, true)).join("")
    : `<div class="account-size">暂无已保存账号</div>`;
}

async function switchAccount(id) {
  const acc = accounts().find((a) => a.id === id);
  if (!acc) return;
  await api("/api/session/switch", {
    method: "POST",
    body: JSON.stringify({ token: acc.token }),
  });
  toast("账号已切换");
  await init();
}

async function showLoginOnly() {
  await api("/api/logout", { method: "POST", body: "{}" }).catch(() => {});
  state.me = null;
  $("appView").classList.add("hidden");
  $("loginView").classList.remove("hidden");
  renderAccountMenus();
}

async function init() {
  try {
    state.me = await api("/api/me");
    showApp();
    await Promise.all([loadFamilies(), loadFiles()]);
  } catch (error) {
    $("loginView").classList.remove("hidden");
    $("appView").classList.add("hidden");
    throw error;
  }
}

async function boot() {
  renderAccountMenus();
  try {
    await init();
  } catch {
    $("loginView").classList.remove("hidden");
    $("appView").classList.add("hidden");
  }
}

function showApp() {
  $("loginView").classList.add("hidden");
  $("appView").classList.remove("hidden");
  $("sideName").textContent =
    state.me.nickname || state.me.userName || "已登录";
  const membership = state.me.membership || {};
  const memberEl = $("sideMember");
  if (membership.checked) {
    memberEl.textContent = membership.isMember
      ? [membership.member?.name || "会员", membership.member?.expireText]
          .filter(Boolean)
          .join(" · ")
      : "普通用户";
    memberEl.classList.toggle("is-member", Boolean(membership.isMember));
    memberEl.classList.remove("hidden");
  } else {
    memberEl.classList.add("hidden");
  }
  $("sidePersonal").textContent =
    `个人 ${fmt(state.me.personalUsedSize)} / ${fmt(state.me.personalTotalSize)}`;
  $("sideFamily").textContent =
    `家庭 ${fmt(state.me.familyUsedSize)} / ${fmt(state.me.familyTotalSize)}`;
  renderAccountMenus();
}

async function loadFamilies() {
  const data = await api("/api/families").catch(() => ({ familyList: [] }));
  const current = new Set(
    Array.from($("spaceSelect").options).map((o) => o.value),
  );
  for (const f of data.familyList || []) {
    const value = String(f.familyId || f.id);
    if (current.has(value)) continue;
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = f.remarkName || f.familyName || `家庭${value}`;
    $("spaceSelect").appendChild(opt);
    $("recycleSpaceSelect").appendChild(opt.cloneNode(true));
  }
}

async function loadFiles() {
  $("fileList").innerHTML =
    "<div class='file'><span></span><span class='muted'>加载中...</span></div>";
  const q = new URLSearchParams({
    familyId: state.familyId,
    fileId: currentFolder(),
  });
  const data = await api(`/api/files?${q}`);
  state.files = data.fileList || [];
  $("crumb").textContent = state.stack.map((x) => x.name).join(" / ");
  renderFiles();
}

function renderFiles() {
  const upRow =
    state.stack.length > 1
      ? `<div class="file" data-up="1"><div>↑</div><div class="name link">..</div><div class="size">-</div><div class="time muted">上级目录</div><div class="actions"></div></div>`
      : "";
  if (!state.files.length) {
    $("fileList").innerHTML =
      upRow +
      "<div class='file'><span></span><span class='muted'>空文件夹</span></div>";
    return;
  }
  $("fileList").innerHTML =
    upRow +
    state.files
      .map(
        (f, i) => `
    <div class="file">
      <div>${f.isFolder ? "📁" : "📄"}</div>
      <div class="name link" data-open="${i}" title="${escapeHtml(f.fileName)}">${escapeHtml(f.fileName)}</div>
      <div class="size">${f.isFolder ? "-" : fmt(f.fileSize)}</div>
      <div class="time muted">${f.lastOpTime || ""}</div>
      <div class="actions">
        ${f.isFolder ? `<button data-open="${i}">打开</button>` : `<button data-down="${i}">下载</button><button data-share="${i}">分享</button>`}
        <button data-ren="${i}">改名</button>
        <button class="danger" data-del="${i}">删除</button>
      </div>
    </div>`,
      )
      .join("");
}

async function loadRecycle() {
  $("recycleList").innerHTML =
    "<div class='file'><span></span><span class='muted'>加载中...</span></div>";
  const q = new URLSearchParams({
    familyId: state.recycleFamilyId,
    pageNum: 1,
    pageSize: 100,
  });
  const data = await api(`/api/recycle?${q}`);
  state.recycleFiles = data.fileList || [];
  renderRecycle();
}

function renderRecycle() {
  if (!state.recycleFiles.length) {
    $("recycleList").innerHTML =
      "<div class='file'><span></span><span class='muted'>回收站为空</span></div>";
    return;
  }
  $("recycleList").innerHTML = state.recycleFiles
    .map(
      (f, i) => `
    <div class="file">
      <div>${f.isFolder ? "📁" : "📄"}</div>
      <div class="name" title="${escapeHtml(f.fileName)}">${escapeHtml(f.fileName)}</div>
      <div class="size">${f.isFolder ? "-" : fmt(f.size || f.fileSize)}</div>
      <div class="time muted">${f.lastOpTime || f.createDate || f.deleteDate || ""}</div>
      <div class="actions"><button data-restore="${i}">还原</button><button class="danger" data-rdel="${i}">彻底删除</button></div>
    </div>`,
    )
    .join("");
}

function growItems(data) {
  const value =
    data?.growList ||
    data?.data ||
    data?.list ||
    data?.recordList ||
    data?.result ||
    data;
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.growList)) return value.growList;
  if (Array.isArray(value?.list)) return value.list;
  if (Array.isArray(value?.records)) return value.records;
  return [];
}

function pickFirst(obj, keys) {
  for (const key of keys) {
    if (obj && obj[key] !== undefined && obj[key] !== null && obj[key] !== "")
      return obj[key];
  }
  return "";
}

function formatGrowSize(value) {
  if (value === "" || value === undefined || value === null) return "-";
  const n = Number(value);
  if (Number.isFinite(n)) return n > 1024 * 1024 ? `+${fmt(n)}` : `+${n} MB`;
  return String(value);
}

function formatGrowTime(value) {
  if (!value) return "";
  const n = Number(value);
  if (Number.isFinite(n)) {
    const ms = n < 10_000_000_000 ? n * 1000 : n;
    return new Date(ms).toLocaleString("zh-CN", { hour12: false });
  }
  return String(value);
}

async function loadGrow() {
  $("growList").innerHTML =
    "<div class='file'><span></span><span class='muted'>加载中...</span></div>";
  const data = await api("/api/grow");
  state.growRecords = growItems(data);
  renderGrow();
}

function renderGrow() {
  if (!state.growRecords.length) {
    $("growList").innerHTML =
      "<div class='file'><span></span><span class='muted'>暂无签到记录</span></div>";
    return;
  }
  $("growList").innerHTML = state.growRecords
    .map((item) => {
      const size = pickFirst(item, [
        "changeValue",
        "size",
        "capacity",
        "growSize",
        "space",
        "value",
        "flow",
        "prizeSpace",
        "reward",
      ]);
      const time = pickFirst(item, [
        "changeTime",
        "time",
        "createTime",
        "createDate",
        "signTime",
        "opTime",
        "date",
        "day",
      ]);
      const taskName =
        pickFirst(item, ["taskName", "name", "title", "desc"]) || "容量变更";
      return `
        <div class="file">
          <div>+</div>
          <div class="name">${escapeHtml(taskName)} ${escapeHtml(formatGrowSize(size))}</div>
          <div class="size">-</div>
          <div class="time muted">${escapeHtml(formatGrowTime(time))}</div>
          <div class="actions"></div>
        </div>`;
    })
    .join("");
}

async function promptValue(title, value = "") {
  return new Promise((resolve) => {
    $("modalTitle").textContent = title;
    $("modalInput").value = value;
    $("modal").classList.remove("hidden");
    $("modalInput").focus();
    $("modalOk").onclick = () => {
      $("modal").classList.add("hidden");
      resolve($("modalInput").value.trim());
    };
    $("modalCancel").onclick = () => {
      $("modal").classList.add("hidden");
      resolve("");
    };
  });
}

async function previewFile(file) {
  if (!canPreview(file)) return false;
  $("previewTitle").textContent = file.fileName;
  $("previewBody").textContent = "加载中...";
  $("previewModal").classList.remove("hidden");
  try {
    const q = new URLSearchParams({
      fileId: file.fileId,
      familyId: state.familyId,
      fileName: file.fileName,
    });
    const result = await api(`/api/preview?${q}`);
    $("previewBody").textContent = result.text || "";
    if (result.truncated)
      $("previewBody").textContent += "\n\n... 文件过大，仅显示前 1MB";
  } catch (error) {
    $("previewBody").textContent = error.message;
  }
  return true;
}

async function previewVideo(file) {
  if (!canVideoPreview(file)) return false;
  $("videoTitle").textContent = file.fileName;
  $("videoPlayer").removeAttribute("src");
  $("videoPlayer").load();
  $("videoModal").classList.remove("hidden");
  try {
    const result = await api(
      `/api/download?fileId=${encodeURIComponent(file.fileId)}&familyId=${state.familyId}`,
    );
    currentVideoUrl = result.url;
    $("videoPlayer").src = result.url;
    $("videoPlayer").load();
    $("videoPlayer")
      .play()
      .catch(() => {});
  } catch (error) {
    toast(error.message);
    $("videoModal").classList.add("hidden");
  }
  return true;
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return "00:00";
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

async function previewAudio(file) {
  if (!canAudioPreview(file)) return false;
  $("audioTitle").textContent = file.fileName;
  $("audioTime").textContent = "00:00 / 00:00";
  $("audioWidget").classList.remove("hidden");
  restoreAudioWidgetPosition();
  try {
    const result = await api(
      `/api/download?fileId=${encodeURIComponent(file.fileId)}&familyId=${state.familyId}`,
    );
    $("audioPlayer").src = result.url;
    $("audioPlayer").load();
    $("audioPlayer")
      .play()
      .catch(() => {});
  } catch (error) {
    toast(error.message);
    $("audioWidget").classList.add("hidden");
  }
  return true;
}

function closeAudioPreview() {
  $("audioPlayer").pause();
  $("audioPlayer").removeAttribute("src");
  $("audioPlayer").load();
  $("audioWidget").classList.add("hidden");
}

function restoreAudioWidgetPosition() {
  const raw = localStorage.getItem("tyy_audio_widget_pos");
  if (!raw) return;
  try {
    const pos = JSON.parse(raw);
    $("audioWidget").style.left = `${pos.left}px`;
    $("audioWidget").style.top = `${pos.top}px`;
    $("audioWidget").style.right = "auto";
  } catch {}
}

function clampAudioWidget(left, top) {
  const rect = $("audioWidget").getBoundingClientRect();
  return {
    left: Math.max(8, Math.min(left, window.innerWidth - rect.width - 8)),
    top: Math.max(8, Math.min(top, window.innerHeight - rect.height - 8)),
  };
}

function closeVideoPreview() {
  $("videoPlayer").pause();
  $("videoPlayer").removeAttribute("src");
  $("videoPlayer").load();
  currentVideoUrl = "";
  $("videoModal").classList.add("hidden");
}

function openExternalProtocol(url) {
  const iframe = document.createElement("iframe");
  iframe.style.display = "none";
  iframe.src = url;
  document.body.appendChild(iframe);
  setTimeout(() => iframe.remove(), 1500);
}

async function handleAccountListClick(event) {
  const remove = event.target.closest("[data-remove-account]");
  const sw = event.target.closest("[data-switch-account]");
  if (remove) {
    event.stopPropagation();
    removeAccount(remove.dataset.removeAccount);
    return;
  }
  if (sw) {
    try {
      await switchAccount(sw.dataset.switchAccount);
    } catch (error) {
      toast(error.message);
    }
  }
}

document.querySelectorAll("[data-login-tab]").forEach((btn) => {
  btn.onclick = () => {
    document
      .querySelectorAll("[data-login-tab]")
      .forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    ["password", "token", "qr"].forEach((name) => {
      $(`${name}LoginPane`).classList.toggle(
        "hidden",
        name !== btn.dataset.loginTab,
      );
    });
  };
});

$("loginAccountList").onclick = handleAccountListClick;
$("accountMenu").onclick = async (event) => {
  const add = event.target.closest("[data-add-account]");
  const logout = event.target.closest("[data-logout-account]");
  if (add) return showLoginOnly();
  if (logout) {
    await api("/api/logout", { method: "POST", body: "{}" });
    location.reload();
    return;
  }
  await handleAccountListClick(event);
};

$("loginBtn").onclick = async () => {
  $("loginBtn").disabled = true;
  try {
    const r = await api("/api/login", {
      method: "POST",
      body: JSON.stringify({
        username: $("username").value.trim(),
        password: $("password").value,
      }),
    });
    state.token = r.token || "";
    toast("鐧诲綍鎴愬姛");
    await init();
    rememberAccount(state.token);
  } catch (error) {
    toast(error.message);
  } finally {
    $("loginBtn").disabled = false;
  }
};

$("tokenLoginBtn").onclick = async () => {
  $("tokenLoginBtn").disabled = true;
  try {
    const r = await api("/api/login/access-token", {
      method: "POST",
      body: JSON.stringify({ access_token: $("accessToken").value.trim() }),
    });
    state.token = r.token || "";
    toast("access_token 登录成功");
    await init();
    rememberAccount(state.token);
  } catch (error) {
    toast(`access_token 登录后校验失败：${error.message}`);
  } finally {
    $("tokenLoginBtn").disabled = false;
  }
};

$("qrBtn").onclick = async () => {
  try {
    $("qrBtn").disabled = true;
    const data = await api("/api/qr/init", { method: "POST", body: "{}" });
    $("qrImg").src = data.imageUrl;
    $("qrImg").classList.remove("hidden");
    $("qrText").textContent = "请扫码确认登录";
    let ticks = 0;
    let timer = null;
    let polling = true;
    const poll = async () => {
      if (!polling) return;
      ticks += 1;
      try {
        const r = await api("/api/qr/poll", {
          method: "POST",
          body: JSON.stringify({ context: data.context }),
        });
        $("qrText").textContent =
          `${r.message || "等待扫码"}，已轮询 ${ticks} 次`;
        if (r.status === 0) {
          polling = false;
          clearInterval(timer);
          $("qrBtn").disabled = false;
          state.token = r.token || "";
          toast("扫码登录成功");
          await init();
          rememberAccount(state.token);
        }
        if ([2, 3, "2", "3"].includes(r.status)) {
          polling = false;
          clearInterval(timer);
          $("qrBtn").disabled = false;
          toast(r.message || "二维码已失效");
        }
      } catch (error) {
        polling = false;
        clearInterval(timer);
        $("qrBtn").disabled = false;
        toast(error.message);
      }
    };
    await poll();
    if (polling) timer = setInterval(poll, 2000);
  } catch (error) {
    $("qrBtn").disabled = false;
    toast(error.message);
  }
};

$("refreshBtn").onclick = loadFiles;
const uploadInput = document.createElement("input");
uploadInput.type = "file";
uploadInput.multiple = true;
uploadInput.className = "hidden";
const uploadBtn = document.createElement("button");
uploadBtn.id = "uploadBtn";
uploadBtn.textContent = "上传";
$("refreshBtn").after(uploadInput, uploadBtn);
uploadBtn.onclick = () => uploadInput.click();
uploadInput.onchange = async () => {
  const files = Array.from(uploadInput.files || []);
  if (!files.length) return;
  uploadBtn.disabled = true;
  try {
    for (const file of files) {
      const form = new FormData();
      form.append("familyId", String(state.familyId));
      form.append("parentFolderId", currentFolder());
      form.append("file", file, file.name);
      toast(`上传中: ${file.name}`);
      await api("/api/upload", { method: "POST", body: form });
    }
    toast("上传完成");
    await loadFiles();
  } catch (error) {
    toast(`上传失败: ${error.message}`);
  } finally {
    uploadInput.value = "";
    uploadBtn.disabled = false;
  }
};
$("spaceSelect").onchange = async (event) => {
  state.familyId = Number(event.target.value);
  state.stack = [{ id: "-11", name: "根目录" }];
  await loadFiles();
};
$("recycleSpaceSelect").onchange = async (event) => {
  state.recycleFamilyId = Number(event.target.value);
  await loadRecycle();
};
$("recycleRefreshBtn").onclick = loadRecycle;
$("recycleClearBtn").onclick = async () => {
  if (!confirm("确定清空当前空间的回收站？")) return;
  try {
    await api("/api/recycle/clear", {
      method: "POST",
      body: JSON.stringify({ familyId: state.recycleFamilyId }),
    });
    toast("已创建清空任务");
    await loadRecycle();
  } catch (error) {
    toast(error.message);
  }
};
$("growRefreshBtn").onclick = loadGrow;
$("signBtn").onclick = async () => {
  try {
    await api("/api/sign", { method: "POST", body: "{}" });
    toast("签到请求已提交");
    await loadGrow();
  } catch (error) {
    toast(error.message);
  }
};
$("mkdirBtn").onclick = async () => {
  const name = $("folderName").value.trim();
  if (!name) return;
  await api("/api/mkdir", {
    method: "POST",
    body: JSON.stringify({
      familyId: state.familyId,
      parentFolderId: currentFolder(),
      folderName: name,
    }),
  });
  $("folderName").value = "";
  await loadFiles();
};

$("fileList").onclick = async (event) => {
  if (event.target.closest("[data-up]")) {
    if (state.stack.length > 1) {
      state.stack.pop();
      await loadFiles();
    }
    return;
  }
  const idx =
    event.target.dataset.open ??
    event.target.dataset.down ??
    event.target.dataset.ren ??
    event.target.dataset.del ??
    event.target.dataset.share;
  if (idx === undefined) return;
  const f = state.files[Number(idx)];
  try {
    if (event.target.dataset.open !== undefined && f.isFolder) {
      state.stack.push({ id: f.fileId, name: f.fileName });
      await loadFiles();
    } else if (event.target.dataset.open !== undefined && canAudioPreview(f)) {
      await previewAudio(f);
    } else if (event.target.dataset.open !== undefined && canVideoPreview(f)) {
      await previewVideo(f);
    } else if (event.target.dataset.open !== undefined && canPreview(f)) {
      await previewFile(f);
    }
    if (event.target.dataset.down !== undefined) {
      const r = await api(
        `/api/download?fileId=${encodeURIComponent(f.fileId)}&familyId=${state.familyId}`,
      );
      open(r.url, "_blank");
    }
    if (event.target.dataset.share !== undefined) {
      const r = await api("/api/share", {
        method: "POST",
        body: JSON.stringify({ fileId: f.fileId, public: false }),
      });
      await navigator.clipboard?.writeText(
        r.shortShareUrl || JSON.stringify(r),
      );
      toast(r.shortShareUrl || "分享已创建");
    }
    if (event.target.dataset.ren !== undefined) {
      const name = await promptValue("重命名", f.fileName);
      if (name) {
        await api("/api/rename", {
          method: "POST",
          body: JSON.stringify({
            familyId: state.familyId,
            fileId: f.fileId,
            newName: name,
            isFolder: f.isFolder,
          }),
        });
        await loadFiles();
      }
    }
    if (
      event.target.dataset.del !== undefined &&
      confirm(`删除 ${f.fileName}？`)
    ) {
      await api("/api/delete", {
        method: "POST",
        body: JSON.stringify({
          familyId: state.familyId,
          taskInfos: [
            {
              fileId: f.fileId,
              fileName: f.fileName,
              isFolder: f.isFolder ? 1 : 0,
            },
          ],
        }),
      });
      await loadFiles();
    }
  } catch (error) {
    toast(error.message);
  }
};

$("previewClose").onclick = () => $("previewModal").classList.add("hidden");
$("previewModal").onclick = (event) => {
  if (event.target === $("previewModal"))
    $("previewModal").classList.add("hidden");
};
$("videoClose").onclick = closeVideoPreview;
$("potplayerBtn").onclick = () => {
  if (!currentVideoUrl) return toast("没有可播放地址");
  const encoded = encodeURIComponent(currentVideoUrl);
  openExternalProtocol(`potplayer://${currentVideoUrl}`);
  setTimeout(
    () => openExternalProtocol(`potplayer://play/?url=${encoded}`),
    250,
  );
  toast(
    "已请求本机 PotPlayer 打开；若无反应，请确认本机已注册 potplayer:// 协议",
  );
};
$("copyVideoUrlBtn").onclick = async () => {
  if (!currentVideoUrl) return toast("没有可复制地址");
  await navigator.clipboard?.writeText(currentVideoUrl);
  toast("已复制视频地址");
};
$("videoModal").onclick = (event) => {
  if (event.target === $("videoModal")) closeVideoPreview();
};
$("audioClose").onclick = closeAudioPreview;
$("audioWidget").onpointerdown = (event) => {
  if (event.target.closest("button") || event.target.closest("audio")) return;
  const rect = $("audioWidget").getBoundingClientRect();
  audioDrag = {
    dx: event.clientX - rect.left,
    dy: event.clientY - rect.top,
  };
  $("audioWidget").setPointerCapture(event.pointerId);
};
$("audioWidget").onpointermove = (event) => {
  if (!audioDrag) return;
  const pos = clampAudioWidget(
    event.clientX - audioDrag.dx,
    event.clientY - audioDrag.dy,
  );
  $("audioWidget").style.left = `${pos.left}px`;
  $("audioWidget").style.top = `${pos.top}px`;
  $("audioWidget").style.right = "auto";
};
$("audioWidget").onpointerup = () => {
  if (!audioDrag) return;
  audioDrag = null;
  const rect = $("audioWidget").getBoundingClientRect();
  localStorage.setItem(
    "tyy_audio_widget_pos",
    JSON.stringify({ left: rect.left, top: rect.top }),
  );
};
$("audioPlayer").ontimeupdate = () => {
  $("audioTime").textContent =
    `${formatTime($("audioPlayer").currentTime)} / ${formatTime($("audioPlayer").duration)}`;
};
$("audioPlayer").onloadedmetadata = $("audioPlayer").ontimeupdate;

$("recycleList").onclick = async (event) => {
  const idx = event.target.dataset.restore ?? event.target.dataset.rdel;
  if (idx === undefined) return;
  const f = state.recycleFiles[Number(idx)];
  const info = {
    fileId: f.fileId || f.id,
    fileName: f.fileName || f.name,
    isFolder: f.isFolder ? 1 : 0,
  };
  try {
    if (event.target.dataset.restore !== undefined) {
      await api("/api/recycle/restore", {
        method: "POST",
        body: JSON.stringify({
          familyId: state.recycleFamilyId,
          taskInfos: [info],
        }),
      });
      toast("已创建还原任务");
    }
    if (
      event.target.dataset.rdel !== undefined &&
      confirm(`彻底删除 ${info.fileName}？`)
    ) {
      await api("/api/recycle/delete", {
        method: "POST",
        body: JSON.stringify({
          familyId: state.recycleFamilyId,
          taskInfos: [info],
        }),
      });
      toast("已创建删除任务");
    }
    await loadRecycle();
  } catch (error) {
    toast(error.message);
  }
};

document.querySelectorAll(".nav button").forEach((btn) => {
  btn.onclick = () => {
    document
      .querySelectorAll(".nav button")
      .forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    ["files", "recycle", "share", "grow", "about"].forEach((tab) =>
      $(tab + "Tab").classList.toggle("hidden", tab !== btn.dataset.tab),
    );
    if (btn.dataset.tab === "recycle" && !state.recycleFiles.length)
      loadRecycle().catch((error) => toast(error.message));
    if (btn.dataset.tab === "grow" && !state.growRecords.length)
      loadGrow().catch((error) => toast(error.message));
  };
});

$("parseShareBtn").onclick = async () => {
  try {
    $("shareResult").innerHTML =
      "<div class='file'><span></span><span class='muted'>解析中...</span></div>";
    const info = await api("/api/share/info", {
      method: "POST",
      body: JSON.stringify({
        shareCode: $("shareCode").value.trim(),
        accessCode: $("accessCode").value.trim(),
      }),
    });
    state.shareInfo = info;
    $("shareMeta").textContent = info.res_code
      ? `状态：${info.res_code}`
      : `分享 ID：${info.shareId || "-"} - ${info.fileName || ""}`;
    if (info.res_code) {
      $("shareResult").innerHTML =
        `<div class="file"><span></span><span>${escapeHtml(info.res_message || info.res_code)}</span></div>`;
      return;
    }
    const q = new URLSearchParams({
      shareInfo: JSON.stringify(info),
      accessCode: $("accessCode").value.trim(),
    });
    const list = await api(`/api/share/list?${q}`);
    state.shareFiles = list.fileList || [];
    $("shareResult").innerHTML = state.shareFiles.length
      ? state.shareFiles
          .map(
            (f) => `
      <div class="file">
        <div>${f.isFolder ? "📁" : "📄"}</div>
        <div class="name">${escapeHtml(f.fileName)}</div>
        <div class="size">${f.isFolder ? "-" : fmt(f.fileSize)}</div>
        <div class="time muted">${f.lastOpTime || ""}</div>
        <div class="actions"><button data-save-share="${f.fileId}">转存到根目录</button></div>
      </div>`,
          )
          .join("")
      : "<div class='file'><span></span><span class='muted'>没有文件</span></div>";
  } catch (error) {
    toast(error.message);
  }
};

$("shareResult").onclick = async (event) => {
  const id = event.target.dataset.saveShare;
  if (!id) return;
  const item = state.shareFiles.find((f) => f.fileId === id);
  if (!item) return;
  try {
    await api("/api/share/save", {
      method: "POST",
      body: JSON.stringify({
        shareInfo: state.shareInfo,
        fileList: [item],
        targetFolderId: "-11",
      }),
    });
    toast("已创建转存任务");
  } catch (error) {
    toast(error.message);
  }
};

boot();
