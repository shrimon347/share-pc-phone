const BASE_CHUNK_SIZE = 512 * 1024;
const RETRY_DELAY_MS = 1500;
const MAX_PARALLEL_SENDS = 2;
const SAFE_MAX_WS_BUFFERED_BYTES = 16 * 1024 * 1024;
const TURBO_MAX_WS_BUFFERED_BYTES = 32 * 1024 * 1024;
const SAFE_PROGRESS_UPDATE_INTERVAL_MS = 220;
const TURBO_PROGRESS_UPDATE_INTERVAL_MS = 400;

const state = {
  ws: null,
  clientId: null,
  devices: [],
  selectedFiles: [],
  resolvedDeviceName: "",
  reconnectTimer: null,
  transfers: new Map(),
  sendWaitQueue: [],
  activeSendCount: 0,
  offerTimeouts: new Map(),
  incomingRequests: [],
  turboMode: false,
  trustedDeviceIds: new Set(),
};

const els = {
  qrImage: document.getElementById("qrImage"),
  connectionUrl: document.getElementById("connectionUrl"),
  localIp: document.getElementById("localIp"),
  statusPill: document.getElementById("statusPill"),
  deviceList: document.getElementById("deviceList"),
  targetDevice: document.getElementById("targetDevice"),
  dropZone: document.getElementById("dropZone"),
  fileInput: document.getElementById("fileInput"),
  selectedFileText: document.getElementById("selectedFileText"),
  previewList: document.getElementById("previewList"),
  sendBtn: document.getElementById("sendBtn"),
  progressLabel: document.getElementById("progressLabel"),
  progressBar: document.getElementById("progressBar"),
  progressPercent: document.getElementById("progressPercent"),
  sourceBytes: document.getElementById("sourceBytes"),
  autoAcceptToggle: document.getElementById("autoAcceptToggle"),
  askSaveToggle: document.getElementById("askSaveToggle"),
  turboModeToggle: document.getElementById("turboModeToggle"),
  queueBody: document.getElementById("queueBody"),
  queueCards: document.getElementById("queueCards"),
  queueStats: document.getElementById("queueStats"),
  modeBadge: document.getElementById("modeBadge"),
  chunkIndicator: document.getElementById("chunkIndicator"),
  receivedList: document.getElementById("receivedList"),
  toastStack: document.getElementById("toastStack"),
  incomingModal: document.getElementById("incomingModal"),
  incomingCount: document.getElementById("incomingCount"),
  incomingFrom: document.getElementById("incomingFrom"),
  incomingName: document.getElementById("incomingName"),
  incomingMeta: document.getElementById("incomingMeta"),
  qrPanel: document.getElementById("qrPanel"),
  currentTransferPanel: document.getElementById("currentTransferPanel"),
  bgBlobA: document.getElementById("bgBlobA"),
  bgBlobB: document.getElementById("bgBlobB"),
  acceptIncomingBtn: document.getElementById("acceptIncomingBtn"),
  rejectIncomingBtn: document.getElementById("rejectIncomingBtn"),
  acceptAllIncomingBtn: document.getElementById("acceptAllIncomingBtn"),
  rejectAllIncomingBtn: document.getElementById("rejectAllIncomingBtn"),
  trustSenderToggle: document.getElementById("trustSenderToggle"),
};

function fmtBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(2)} ${units[idx]}`;
}

function fmtChunkSize(bytes) {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(bytes % (1024 * 1024) === 0 ? 0 : 1)}MB`;
  }
  return `${Math.round(bytes / 1024)}KB`;
}

function isLightTheme() {
  return false;
}

function setProgress(percent, label) {
  const p = Math.max(0, Math.min(100, percent));
  els.progressBar.style.width = `${p}%`;
  els.progressPercent.textContent = `${p.toFixed(0)}%`;
  if (label) els.progressLabel.textContent = label;
}

function setSourceBytes(received, total) {
  els.sourceBytes.textContent = `Source data: ${fmtBytes(received)} / ${fmtBytes(total)}`;
}

function showToast(message, tone = "info", timeout = 3600) {
  const toneClass =
    tone === "success"
      ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-100"
      : tone === "error"
        ? "border-rose-400/30 bg-rose-500/10 text-rose-100"
        : "border-white/15 bg-slate-900/85 text-slate-100";
  const el = document.createElement("div");
  el.className = `rounded-xl border p-3 text-sm shadow-lg transition-all duration-200 ${toneClass}`;
  el.textContent = message;
  els.toastStack.appendChild(el);
  window.setTimeout(() => {
    el.style.opacity = "0";
    el.style.transform = "translateY(6px) scale(0.98)";
    window.setTimeout(() => el.remove(), 180);
  }, timeout);
}

function detectDeviceKind() {
  const ua = navigator.userAgent.toLowerCase();
  return /android|iphone|ipad|mobile/.test(ua) ? "phone" : "pc";
}

function detectBrowserName() {
  const ua = navigator.userAgent;
  if (/Edg\//.test(ua)) return "Edge";
  if (/Chrome\//.test(ua) && !/Edg\//.test(ua)) return "Chrome";
  if (/Firefox\//.test(ua)) return "Firefox";
  if (/Safari\//.test(ua) && !/Chrome\//.test(ua)) return "Safari";
  return "Browser";
}

function normalizeDesktopPlatform() {
  const raw = (
    (navigator.userAgentData && navigator.userAgentData.platform) ||
    navigator.platform ||
    ""
  ).toLowerCase();
  if (raw.includes("win")) return "Windows";
  if (raw.includes("mac")) return "macOS";
  if (raw.includes("linux")) return "Linux";
  if (raw.includes("android")) return "Android";
  if (raw.includes("iphone") || raw.includes("ipad") || raw.includes("ios")) return "iOS";
  return "Unknown";
}

function parseAndroidModelFromUA() {
  const ua = navigator.userAgent || "";
  // Common Android UA segment: "... Android 11; RMX2001 Build/..."
  // or branded token containing "realme".
  const androidMatch = ua.match(/Android\s[\d.]+;\s*([^;]+?)\sBuild\//i);
  const token = androidMatch ? androidMatch[1].trim() : "";
  const lowerUA = ua.toLowerCase();

  // Popular brand model-code mappings.
  const modelMap = {
    // Realme
    "rmx2001": "realme 6",
    "rmx2002": "realme 6",
    "rmx2061": "realme 6 Pro",
    "rmx2003": "realme 6",
    // Samsung
    "sm-g991b": "Samsung Galaxy S21",
    "sm-g996b": "Samsung Galaxy S21+",
    "sm-g998b": "Samsung Galaxy S21 Ultra",
    "sm-a525f": "Samsung Galaxy A52",
    "sm-a546e": "Samsung Galaxy A54",
    // Xiaomi / Redmi / POCO
    "m2012k11ag": "Xiaomi Mi 11T Pro",
    "2201116sg": "Xiaomi 11i",
    "2201117ti": "Redmi Note 11",
    // OnePlus
    "le2113": "OnePlus 9 Pro",
    "cph2449": "OnePlus 11R",
    // Oppo / Vivo / Huawei
    "cph2487": "Oppo Reno 8",
    "v2230": "Vivo V27",
    "ana-nx9": "Huawei P40",
  };

  const tokenLower = token.toLowerCase();
  if (tokenLower in modelMap) return modelMap[tokenLower];

  // If token already contains known brand name, use directly.
  const knownBrands = [
    "samsung",
    "galaxy",
    "xiaomi",
    "redmi",
    "poco",
    "oneplus",
    "oppo",
    "vivo",
    "huawei",
    "honor",
    "realme",
    "motorola",
    "moto",
    "nokia",
    "infinix",
    "tecno",
    "pixel",
  ];
  if (knownBrands.some((b) => tokenLower.includes(b))) return token;

  // Detect mapped codes anywhere in UA.
  for (const [code, name] of Object.entries(modelMap)) {
    if (lowerUA.includes(code)) return name;
  }

  // Brand-only fallback when model code unavailable.
  if (lowerUA.includes("samsung") || lowerUA.includes("sm-")) return "Samsung Phone";
  if (lowerUA.includes("xiaomi")) return "Xiaomi Phone";
  if (lowerUA.includes("redmi")) return "Redmi Phone";
  if (lowerUA.includes("poco")) return "POCO Phone";
  if (lowerUA.includes("oneplus")) return "OnePlus Phone";
  if (lowerUA.includes("oppo")) return "Oppo Phone";
  if (lowerUA.includes("vivo")) return "Vivo Phone";
  if (lowerUA.includes("huawei")) return "Huawei Phone";
  if (lowerUA.includes("honor")) return "Honor Phone";
  if (lowerUA.includes("realme")) return "realme Phone";
  if (lowerUA.includes("pixel")) return "Google Pixel";

  // Generic fallback: use Android model token when available.
  if (token) return token;
  return "";
}

function createDeviceNameFallback() {
  const kind = detectDeviceKind();
  const browser = detectBrowserName();
  const platform = normalizeDesktopPlatform();
  const parsedModel = parseAndroidModelFromUA();
  if (kind === "phone" && parsedModel) {
    return `${parsedModel} • ${browser}`;
  }
  if (kind === "phone") {
    return `Phone • ${platform} • ${browser}`;
  }
  return `PC • ${platform} • ${browser}`;
}

async function resolveActualDeviceName() {
  const fallback = createDeviceNameFallback();
  try {
    if (navigator.userAgentData && typeof navigator.userAgentData.getHighEntropyValues === "function") {
      const info = await navigator.userAgentData.getHighEntropyValues([
        "model",
        "platform",
        "platformVersion",
      ]);
      const kind = detectDeviceKind();
      const browser = detectBrowserName();
      const model = (info.model || "").trim();
      const platform = (info.platform || navigator.userAgentData.platform || navigator.platform || "Unknown").trim();
      if (model) {
        return `${kind === "phone" ? "Phone" : "PC"} • ${model} • ${browser}`;
      }
      return `${kind === "phone" ? "Phone" : "PC"} • ${platform} • ${browser}`;
    }
  } catch (_) {
    // Ignore and use fallback when browser blocks model info.
  }
  return fallback;
}

function getDeviceName() {
  return state.resolvedDeviceName || createDeviceNameFallback();
}

function resolveChunkSize(fileSize) {
  if (state.turboMode) {
    if (fileSize > 1500 * 1024 * 1024) return 4 * 1024 * 1024;
    return 2 * 1024 * 1024;
  }
  const isPhone = detectDeviceKind() === "phone";
  if (isPhone) {
    if (fileSize > 600 * 1024 * 1024) return 1024 * 1024;
    return BASE_CHUNK_SIZE;
  }
  if (fileSize > 600 * 1024 * 1024) return 2 * 1024 * 1024;
  if (fileSize > 120 * 1024 * 1024) return 1024 * 1024;
  return BASE_CHUNK_SIZE;
}

function maxBufferedBytes() {
  return state.turboMode ? TURBO_MAX_WS_BUFFERED_BYTES : SAFE_MAX_WS_BUFFERED_BYTES;
}

function progressSignalIntervalMs() {
  return state.turboMode ? TURBO_PROGRESS_UPDATE_INTERVAL_MS : SAFE_PROGRESS_UPDATE_INTERVAL_MS;
}

function renderModeBadge() {
  if (!els.modeBadge) return;
  if (state.turboMode) {
    els.modeBadge.textContent = "Turbo";
    els.modeBadge.className =
      "rounded-full border border-orange-300/30 bg-orange-500/20 px-2 py-1 text-[11px] text-orange-200";
  } else {
    els.modeBadge.textContent = "Safe";
    els.modeBadge.className =
      "rounded-full border border-slate-400/20 bg-slate-500/10 px-2 py-1 text-[11px] text-slate-300";
  }
  renderChunkIndicator();
}

function renderChunkIndicator(activeChunkSize) {
  if (!els.chunkIndicator) return;
  let size = activeChunkSize;
  if (!size) {
    const activeTransfer = [...state.transfers.values()].find((t) =>
      ["sending", "offered", "waiting_accept", "pending"].includes(t.status) && t.chunkSize,
    );
    size = activeTransfer?.chunkSize || (state.turboMode ? 2 * 1024 * 1024 : BASE_CHUNK_SIZE);
  }
  els.chunkIndicator.textContent = `Chunk: ${fmtChunkSize(size)}`;
}

function renderDevices() {
  const light = isLightTheme();
  const primaryText = light ? "text-slate-900" : "text-slate-100";
  const secondaryText = light ? "text-slate-600" : "text-slate-400";
  const cardBg = light ? "bg-slate-50" : "bg-white/[0.03]";
  const others = state.devices.filter((d) => d.id !== state.clientId);
  els.deviceList.innerHTML = "";
  els.targetDevice.innerHTML = "";

  if (!others.length) {
    const li = document.createElement("li");
    li.className = `rounded-lg border border-white/10 ${cardBg} p-3 text-sm ${secondaryText}`;
    li.textContent = "No other device connected yet.";
    els.deviceList.appendChild(li);

    const option = document.createElement("option");
    option.value = "";
    option.textContent = "No target devices";
    els.targetDevice.appendChild(option);
    els.sendBtn.disabled = true;
    return;
  }

  for (const device of others) {
    const li = document.createElement("li");
    li.className = `flex items-center justify-between rounded-lg border border-white/10 ${cardBg} p-3`;
    li.innerHTML = `
      <div>
        <p class="text-sm ${primaryText}">${device.name}</p>
        <p class="text-xs ${secondaryText}">${device.kind}</p>
      </div>
      <span class="inline-flex items-center gap-1 text-xs text-emerald-300">
        <span class="h-2 w-2 rounded-full bg-emerald-400"></span> online
      </span>
    `;
    els.deviceList.appendChild(li);

    const option = document.createElement("option");
    option.value = device.id;
    option.textContent = device.name;
    els.targetDevice.appendChild(option);
  }
  if (others.length) {
    els.targetDevice.value = others[0].id;
  }
  els.sendBtn.disabled = false;
}

function setTheme() {}
function setAccent() {}
function applyAccentToExperience() {}
function applyThemePalette() {}

function initAppearance() {
  document.documentElement.classList.add("dark");
  document.documentElement.classList.remove("light");
  document.documentElement.setAttribute("data-theme", "dark");
}

function initReceivePreference() {
  const saved = localStorage.getItem("sharelan-auto-accept");
  const autoAccept = saved === "true";
  els.autoAcceptToggle.checked = autoAccept;

  els.autoAcceptToggle.addEventListener("change", () => {
    const enabled = els.autoAcceptToggle.checked;
    localStorage.setItem("sharelan-auto-accept", enabled ? "true" : "false");
    showToast(
      enabled
        ? "Auto-accept enabled. Incoming files will be accepted automatically."
        : "Auto-accept disabled. Each incoming file needs your permission.",
      "info",
      2600,
    );
  });

  const savePref = localStorage.getItem("sharelan-ask-save");
  const askSave = savePref === "true";
  els.askSaveToggle.checked = askSave;
  els.askSaveToggle.addEventListener("change", () => {
    const enabled = els.askSaveToggle.checked;
    localStorage.setItem("sharelan-ask-save", enabled ? "true" : "false");
    showToast(
      enabled
        ? "Will ask save location on accept (desktop)."
        : "Save prompt disabled. Browser default download will be used.",
      "info",
      2400,
    );
  });

  const turboPref = localStorage.getItem("sharelan-turbo-mode");
  state.turboMode = turboPref === "true";
  renderModeBadge();
  if (els.turboModeToggle) {
    els.turboModeToggle.checked = state.turboMode;
    els.turboModeToggle.addEventListener("change", () => {
      state.turboMode = els.turboModeToggle.checked;
      localStorage.setItem("sharelan-turbo-mode", state.turboMode ? "true" : "false");
      renderModeBadge();
      showToast(
        state.turboMode
          ? "Turbo mode enabled. Using larger chunk sizes."
          : "Turbo mode disabled. Using safe transfer mode.",
        "info",
        2600,
      );
    });
  }
}

function addReceivedItem(fileName, size, blobUrl) {
  const light = isLightTheme();
  const li = document.createElement("li");
  li.className = `flex items-center justify-between rounded-xl border border-white/10 ${light ? "bg-slate-50" : "bg-white/[0.04]"} p-3`;
  li.innerHTML = `
    <div>
      <p class="text-sm ${light ? "text-slate-900" : "text-slate-100"}">${fileName}</p>
      <p class="text-xs ${light ? "text-slate-600" : "text-slate-400"}">${fmtBytes(size)}</p>
    </div>
    <button class="rounded-lg border border-orange-300/40 bg-orange-500/15 px-3 py-1 text-xs hover:bg-orange-500/25">Download</button>
  `;
  const btn = li.querySelector("button");
  btn.addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  });
  els.receivedList.prepend(li);
}

function renderSelectedPreviews() {
  els.previewList.innerHTML = "";
  for (const file of state.selectedFiles) {
    const card = document.createElement("div");
    card.className = "rounded-xl border border-white/10 bg-white/[0.04] p-2";
    const isImage = file.type.startsWith("image/");
    const top = isImage
      ? `<img class="h-20 w-full rounded-lg object-cover" src="${URL.createObjectURL(file)}" alt="${file.name}" />`
      : `<div class="flex h-20 items-center justify-center rounded-lg border border-orange-300/30 bg-orange-500/15 text-sm font-semibold">${(file.name.split(".").pop() || "FILE").slice(0, 4).toUpperCase()}</div>`;
    card.innerHTML = `
      ${top}
      <p class="mt-1 truncate text-xs">${file.name}</p>
      <p class="text-[11px] text-slate-400">${fmtBytes(file.size)}</p>
    `;
    els.previewList.appendChild(card);
  }
}

function renderIncomingModal() {
  if (!state.incomingRequests.length) {
    els.incomingModal.classList.add("hidden");
    els.incomingModal.classList.remove("flex");
    return;
  }
  const item = state.incomingRequests[0];
  els.incomingCount.textContent = `${state.incomingRequests.length} pending`;
  els.incomingFrom.textContent = `From: ${item.fromName || "Unknown device"}`;
  els.incomingName.textContent = item.file.name;
  els.incomingMeta.textContent = `${fmtBytes(item.file.size)} • ${item.file.type || "Unknown type"}`;
  if (els.trustSenderToggle) {
    const alreadyTrusted = state.trustedDeviceIds.has(item.from);
    els.trustSenderToggle.checked = alreadyTrusted;
    els.trustSenderToggle.disabled = alreadyTrusted;
  }
  els.incomingModal.classList.remove("hidden");
  els.incomingModal.classList.add("flex");
}

async function prepareIncomingSave(file) {
  const canPick = typeof window.showSaveFilePicker === "function";
  const shouldAsk = els.askSaveToggle.checked && detectDeviceKind() === "pc";
  if (!canPick || !shouldAsk) return { writable: null, mode: "download" };
  try {
    const ext = file.name.includes(".") ? file.name.split(".").pop() : "";
    const handle = await window.showSaveFilePicker({
      suggestedName: file.name,
      types: [
        {
          description: "Incoming file",
          accept: { "application/octet-stream": ext ? [`.${ext}`] : [".bin"] },
        },
      ],
    });
    const writable = await handle.createWritable();
    return { writable, mode: "stream-save" };
  } catch (err) {
    // Fallback to browser download when picker fails/cancels.
    showToast("Save picker unavailable/canceled, using browser download.", "info", 2800);
    return { writable: null, mode: "download" };
  }
}

async function respondIncoming(accepted) {
  if (!state.incomingRequests.length) return;
  const item = state.incomingRequests.shift();
  if (accepted) {
    const saveTarget = await prepareIncomingSave(item.file);
    const t = state.transfers.get(item.file.id);
    if (t) {
      updateTransfer(item.file.id, {
        writable: saveTarget.writable,
        saveMode: saveTarget.mode,
      });
    }
    if (els.trustSenderToggle?.checked) {
      state.trustedDeviceIds.add(item.from);
      showToast(`Trusted ${item.fromName || "device"} for this session`, "success", 2200);
    }
  }
  const ok = sendJson({
    type: "file_response",
    to: item.from,
    fileId: item.file.id,
    accepted,
  });
  if (!ok) {
    updateTransfer(item.file.id, { status: "failed", reason: "Socket is offline" });
    showToast("Could not respond: socket offline", "error");
  } else {
    updateTransfer(item.file.id, { status: accepted ? "receiving" : "declined" });
    sendJson({
      type: "toast",
      to: item.from,
      tone: accepted ? "success" : "error",
      message: accepted
        ? `${getDeviceName()} accepted ${item.file.name}`
        : `${getDeviceName()} rejected ${item.file.name}`,
    });
    showToast(accepted ? `Accepted ${item.file.name}` : `Rejected ${item.file.name}`, accepted ? "success" : "error");
  }
  renderIncomingModal();
}

async function respondAllIncoming(accepted) {
  const total = state.incomingRequests.length;
  if (!total) return;
  for (let i = 0; i < total; i += 1) {
    // Process sequentially to keep save picker/WS flow stable.
    // eslint-disable-next-line no-await-in-loop
    await respondIncoming(accepted);
  }
  showToast(
    accepted ? `Accepted ${total} incoming file(s)` : `Rejected ${total} incoming file(s)`,
    accepted ? "success" : "error",
    2600,
  );
}

async function loadConnectionInfo() {
  const res = await fetch("/api/info");
  const data = await res.json();
  els.connectionUrl.textContent = data.url;
  els.localIp.textContent = `Local IP: ${data.ip}`;
  const qrMode = data.url_mode === "lan" ? "lan" : data.url_mode === "public" ? "public" : "auto";
  els.qrImage.src = `/api/qrcode?mode=${encodeURIComponent(qrMode)}&ts=${Date.now()}`;
  els.qrImage.classList.remove("hidden");
  els.qrImage.onerror = () => {
    showToast("QR failed to load. Refresh page once.", "error", 4000);
    els.qrImage.classList.add("hidden");
  };
}

function wsUrl() {
  const proto = window.location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${window.location.host}/ws`;
}

function connectSocket() {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) return;
  const ws = new WebSocket(wsUrl());
  ws.binaryType = "arraybuffer";

  ws.onopen = () => {
    state.ws = ws;
    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }
    els.statusPill.innerHTML =
      '<span class="h-2 w-2 animate-pulseSoft rounded-full bg-emerald-400"></span> Online';
    ws.send(
      JSON.stringify({
        type: "hello",
        name: getDeviceName(),
        kind: detectDeviceKind(),
      }),
    );
    showToast("Connected to relay", "success", 2000);
    renderDevices();
  };

  ws.onclose = () => {
    els.statusPill.innerHTML =
      '<span class="h-2 w-2 rounded-full bg-rose-400"></span> Offline';
    for (const transfer of state.transfers.values()) {
      if (transfer.direction === "out" && ["pending", "offered", "sending", "sent"].includes(transfer.status)) {
        updateTransfer(transfer.id, { status: "failed", reason: "Connection lost" });
      }
    }
    showToast("Connection lost. Reconnecting...", "error", 2000);
    state.reconnectTimer = window.setTimeout(connectSocket, RETRY_DELAY_MS);
  };

  ws.onerror = () => {
    ws.close();
  };

  ws.onmessage = async (event) => {
    try {
      if (typeof event.data === "string") {
        handleJsonMessage(JSON.parse(event.data));
      } else {
        await handleBinaryChunk(event.data);
      }
    } catch (err) {
      const reason = err?.message || "Message parse/handle failure";
      showToast(`Transfer error: ${reason}`, "error", 5000);
    }
  };
}

function createTransfer(rec) {
  state.transfers.set(rec.id, {
    id: rec.id,
    fileName: rec.fileName,
    size: rec.size,
    type: rec.type || "",
    to: rec.to || null,
    from: rec.from || null,
    direction: rec.direction,
    status: rec.status,
    sent: rec.sent || 0,
    received: rec.received || 0,
    speed: rec.speed || "0 B/s",
    chunks: rec.chunks || [],
    startedAt: performance.now(),
    file: rec.file || null,
    reason: rec.reason || "",
    writeChain: Promise.resolve(),
    lastProgressSignalAt: 0,
  });
  renderQueue();
}

function updateTransfer(id, patch) {
  const t = state.transfers.get(id);
  if (!t) return;
  Object.assign(t, patch);
  renderQueue();
}

function renderQueue() {
  const light = isLightTheme();
  const primaryText = light ? "text-slate-900" : "text-slate-200";
  const secondaryText = light ? "text-slate-600" : "text-slate-300";
  const mutedText = light ? "text-slate-500" : "text-slate-400";
  const items = [...state.transfers.values()].sort((a, b) => b.startedAt - a.startedAt);
  els.queueBody.innerHTML = "";
  if (els.queueCards) els.queueCards.innerHTML = "";
  let pending = 0;
  let active = 0;
  let finished = 0;
  for (const t of items) {
    if (t.status === "pending") pending += 1;
    else if (["offered", "sending", "receiving"].includes(t.status)) active += 1;
    else finished += 1;

    const value = t.direction === "out" ? t.sent : t.received;
    const pct = t.size > 0 ? ((value / t.size) * 100).toFixed(0) : "0";
    const statusText = t.reason ? `${t.status} (${t.reason})` : t.status;
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="px-3 py-2 ${primaryText}">${t.fileName}<div class="text-xs ${mutedText}">${fmtBytes(t.size)}</div></td>
      <td class="px-3 py-2 ${secondaryText}">${t.direction === "out" ? "PC/Phone -> target" : "source -> this device"}</td>
      <td class="px-3 py-2 ${secondaryText}">${statusText}</td>
      <td class="px-3 py-2 ${secondaryText}">${pct}% (${fmtBytes(value)})</td>
      <td class="px-3 py-2 ${secondaryText}">${t.speed}</td>
    `;
    els.queueBody.appendChild(tr);

    if (els.queueCards) {
      const card = document.createElement("div");
      card.className = `rounded-xl border border-white/10 ${light ? "bg-slate-50" : "bg-black/30"} p-3`;
      card.innerHTML = `
        <p class="text-sm ${light ? "text-slate-900" : "text-slate-100"}">${t.fileName}</p>
        <p class="mt-0.5 text-xs ${light ? "text-slate-600" : "text-slate-400"}">${fmtBytes(t.size)} • ${t.direction === "out" ? "outgoing" : "incoming"}</p>
        <div class="mt-2 flex items-center justify-between text-xs">
          <span class="${light ? "text-slate-700" : "text-slate-300"}">${statusText}</span>
          <span class="${light ? "text-slate-600" : "text-slate-400"}">${pct}%</span>
        </div>
        <p class="mt-1 text-[11px] ${light ? "text-slate-600" : "text-slate-400"}">${fmtBytes(value)} • ${t.speed}</p>
      `;
      els.queueCards.appendChild(card);
    }
  }
  els.queueStats.textContent = `Pending: ${pending} • Active: ${active} • Finished: ${finished}`;
}

function sendJson(payload) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return false;
  try {
    state.ws.send(JSON.stringify(payload));
    return true;
  } catch (err) {
    showToast(`Socket send error: ${err?.message || "unknown"}`, "error", 5000);
    return false;
  }
}

function handleJsonMessage(payload) {
  switch (payload.type) {
    case "welcome":
      state.clientId = payload.clientId;
      renderDevices();
      break;
    case "device_list":
      state.devices = payload.devices || [];
      renderDevices();
      break;
    case "file_offer":
      onFileOffer(payload);
      break;
    case "file_response":
      onFileResponse(payload);
      break;
    case "offer_relayed":
      onOfferRelayed(payload);
      break;
    case "progress_update":
      if (payload.fileId) {
        const t = state.transfers.get(payload.fileId);
        if (t && payload.bytes != null) {
          updateTransfer(payload.fileId, {
            sent: payload.bytes,
            speed: payload.speed || t.speed,
          });
          const percent = (payload.bytes / t.size) * 100;
          setProgress(percent, `Target received ${fmtBytes(payload.bytes)} / ${fmtBytes(t.size)}`);
          setSourceBytes(payload.bytes, t.size);
        } else if (payload.percent != null) {
          setProgress(payload.percent, `Receiving on target: ${payload.percent.toFixed(0)}%`);
        }
      }
      break;
    case "transfer_complete":
      showToast(`${payload.fromName || "Device"} received your file`, "success");
      updateTransfer(payload.fileId, { status: "finished", sent: state.transfers.get(payload.fileId)?.size || 0 });
      setProgress(100, "Transfer complete");
      break;
    case "send_error":
      onSendError(payload);
      break;
    case "toast":
      showToast(payload.message || "Notification", payload.tone || "info", 3000);
      break;
    default:
      break;
  }
}

function onSendError(payload) {
  const reason = payload.reason || "Unknown transfer error";
  if (payload.fileId && state.transfers.has(payload.fileId)) {
    updateTransfer(payload.fileId, { status: "failed", reason });
  }
  showToast(`Send failed: ${reason}`, "error", 4500);
}

function onFileOffer(payload) {
  const offer = payload.file;
  if (!offer) return;
  createTransfer({
    id: offer.id,
    fileName: offer.name,
    size: offer.size,
    type: offer.type,
    from: payload.from,
    direction: "in",
    status: "pending",
    received: 0,
    chunks: [],
  });
  showToast(`Incoming: ${offer.name} (${fmtBytes(offer.size)})`);

  if (els.autoAcceptToggle.checked || state.trustedDeviceIds.has(payload.from)) {
    state.incomingRequests.push({
      from: payload.from,
      fromName: payload.fromName,
      file: offer,
    });
    respondIncoming(true);
    return;
  }

  state.incomingRequests.push({
    from: payload.from,
    fromName: payload.fromName,
    file: offer,
  });
  renderIncomingModal();
}

function onFileResponse(payload) {
  const transfer = state.transfers.get(payload.fileId);
  if (!transfer) return;
  if (!payload.accepted) {
    showToast("Receiver declined the file", "error");
    updateTransfer(payload.fileId, { status: "declined", reason: "Receiver declined" });
    return;
  }
  const timeoutId = state.offerTimeouts.get(payload.fileId);
  if (timeoutId) {
    clearTimeout(timeoutId);
    state.offerTimeouts.delete(payload.fileId);
  }
  updateTransfer(payload.fileId, { status: "offered" });
  showToast(`Receiver accepted ${transfer.fileName}`, "success");
  state.sendWaitQueue.push(payload.fileId);
  pumpSendQueue();
}

function onOfferRelayed(payload) {
  const transfer = state.transfers.get(payload.fileId);
  if (!transfer) return;
  updateTransfer(payload.fileId, {
    status: "waiting_accept",
    reason: `Offer delivered to ${payload.targetName || "target"}`,
  });
  showToast(`Offer delivered to ${payload.targetName || "target"}, waiting accept...`, "info", 2400);
}

function buildBinaryPacket(headerObj, chunkBytes) {
  const headerBytes = new TextEncoder().encode(JSON.stringify(headerObj));
  const headLen = headerBytes.length;
  const packet = new Uint8Array(4 + headLen + chunkBytes.byteLength);
  new DataView(packet.buffer).setUint32(0, headLen, false);
  packet.set(headerBytes, 4);
  packet.set(new Uint8Array(chunkBytes), 4 + headLen);
  return packet.buffer;
}

function parseBinaryPacket(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  if (arrayBuffer.byteLength < 4) {
    throw new Error("Corrupted packet (too small)");
  }
  const headerLen = view.getUint32(0, false);
  if (headerLen <= 0 || 4 + headerLen > arrayBuffer.byteLength) {
    throw new Error("Corrupted packet header");
  }
  const headerRaw = new Uint8Array(arrayBuffer, 4, headerLen);
  const chunk = arrayBuffer.slice(4 + headerLen);
  const header = JSON.parse(new TextDecoder().decode(headerRaw));
  return { header, chunk };
}

async function waitForSocketDrain(ws) {
  while (ws && ws.readyState === WebSocket.OPEN && ws.bufferedAmount > maxBufferedBytes()) {
    // Short sleep to let browser flush frames to network.
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 4));
  }
}

async function streamFileChunks(transfer) {
  const { file, to, id: fileId } = transfer;
  const chunkSize = transfer.chunkSize || resolveChunkSize(file.size);
  renderChunkIndicator(chunkSize);
  const totalChunks = Math.ceil(file.size / chunkSize);
  let bytesSent = 0;
  const startedAt = performance.now();
  updateTransfer(fileId, { status: "sending" });

  for (let seq = 0; seq < totalChunks; seq += 1) {
    const start = seq * chunkSize;
    const end = Math.min(file.size, start + chunkSize);
    const buffer = await file.slice(start, end).arrayBuffer();

    const packet = buildBinaryPacket(
      {
        type: "file_chunk",
        to,
        from: state.clientId,
        fileId,
        seq,
        isLast: seq === totalChunks - 1,
      },
      buffer,
    );
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      throw new Error("WebSocket closed");
    }
    // Backpressure guard prevents massive buffered queue and keeps throughput stable.
    // eslint-disable-next-line no-await-in-loop
    if (seq % 4 === 0) {
      // eslint-disable-next-line no-await-in-loop
      await waitForSocketDrain(state.ws);
      // Auto-fallback if turbo causes excessive buffering.
      if (state.turboMode && state.ws.bufferedAmount > TURBO_MAX_WS_BUFFERED_BYTES * 0.8) {
        state.turboMode = false;
        if (els.turboModeToggle) els.turboModeToggle.checked = false;
        localStorage.setItem("sharelan-turbo-mode", "false");
        renderModeBadge();
        showToast("Turbo fallback: switched to safe mode due to network/device backpressure.", "error", 4200);
      }
    }
    state.ws.send(packet);
    bytesSent += end - start;
    if (seq % 2 === 0 || seq === totalChunks - 1) {
      const percent = (bytesSent / file.size) * 100;
      const elapsedSec = Math.max(0.2, (performance.now() - startedAt) / 1000);
      const speed = fmtBytes(bytesSent / elapsedSec);
      setProgress(percent, `Sending ${file.name} @ ${speed}/s`);
      setSourceBytes(bytesSent, file.size);
      updateTransfer(fileId, {
        sent: bytesSent,
        speed: `${speed}/s`,
      });
    }
    if (seq % (state.turboMode ? 40 : 24) === 0) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  }
  updateTransfer(fileId, { status: "sent" });
}

async function handleBinaryChunk(arrayBuffer) {
  const { header, chunk } = parseBinaryPacket(arrayBuffer);
  if (header.type !== "file_chunk") return;

  const transfer = state.transfers.get(header.fileId);
  if (!transfer) {
    showToast("Chunk received for unknown transfer. Sender/receiver out of sync.", "error", 4500);
    return;
  }

  transfer.chunks.push(chunk);
  if (transfer.writable) {
    transfer.writeChain = transfer.writeChain
      .then(() => transfer.writable.write(chunk))
      .catch((err) => {
        updateTransfer(header.fileId, { status: "failed", reason: `Disk write failed: ${err?.message || "unknown"}` });
        showToast(`Disk write failed: ${err?.message || "unknown"}`, "error");
      });
  }
  transfer.received += chunk.byteLength;
  const percent = (transfer.received / transfer.size) * 100;
  const elapsedSec = Math.max(0.2, (performance.now() - transfer.startedAt) / 1000);
  const speed = fmtBytes(transfer.received / elapsedSec);
  updateTransfer(header.fileId, {
    status: "receiving",
    received: transfer.received,
    speed: `${speed}/s`,
  });
  setProgress(percent, `Receiving ${transfer.fileName} @ ${speed}/s`);
  setSourceBytes(transfer.received, transfer.size);

  const now = performance.now();
  if (header.isLast || now - transfer.lastProgressSignalAt >= progressSignalIntervalMs()) {
    transfer.lastProgressSignalAt = now;
    sendJson({
      type: "progress_update",
      to: transfer.from,
      fileId: header.fileId,
      percent,
      bytes: transfer.received,
      speed: `${speed}/s`,
    });
  }

  if (header.isLast || transfer.received >= transfer.size) {
    if (transfer.writable) {
      await transfer.writeChain;
      await transfer.writable.close().catch(() => {});
      showToast(`Saved ${transfer.fileName} to selected location`, "success");
    } else {
      const blob = new Blob(transfer.chunks, { type: transfer.type || "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      addReceivedItem(transfer.fileName, transfer.size, url);
      const a = document.createElement("a");
      a.href = url;
      a.download = transfer.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Keep URL alive for manual re-download in strict browsers.
      window.setTimeout(() => URL.revokeObjectURL(url), 30 * 60 * 1000);
    }

    sendJson({
      type: "transfer_complete",
      to: transfer.from,
      fileId: header.fileId,
    });
    sendJson({
      type: "toast",
      to: transfer.from,
      tone: "success",
      message: `${getDeviceName()} received ${transfer.fileName}`,
    });
    showToast(`Downloaded ${transfer.fileName}`, "success");
    setProgress(100, `Downloaded ${transfer.fileName}`);
    updateTransfer(header.fileId, { status: "finished", received: transfer.size });
    transfer.chunks = [];
  }
}

function initDropZone() {
  const onPick = (fileList) => {
    state.selectedFiles = fileList ? [...fileList] : [];
    if (!state.selectedFiles.length) {
      els.selectedFileText.textContent = "No file selected";
      els.previewList.innerHTML = "";
      return;
    }
    const total = state.selectedFiles.reduce((sum, f) => sum + f.size, 0);
    els.selectedFileText.textContent = `${state.selectedFiles.length} files (${fmtBytes(total)}) selected`;
    renderSelectedPreviews();
    showToast(`${state.selectedFiles.length} file(s) ready to send`, "success", 1800);
  };

  els.dropZone.addEventListener("click", () => els.fileInput.click());
  els.fileInput.addEventListener("change", () => onPick(els.fileInput.files));

  ["dragenter", "dragover"].forEach((eventName) => {
    els.dropZone.addEventListener(eventName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      els.dropZone.classList.add("border-orange-300/40", "bg-orange-500/10");
    });
  });
  ["dragleave", "drop"].forEach((eventName) => {
    els.dropZone.addEventListener(eventName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      els.dropZone.classList.remove("border-orange-300/40", "bg-orange-500/10");
    });
  });
  els.dropZone.addEventListener("drop", (e) => {
    const files = e.dataTransfer.files;
    if (files?.length) onPick(files);
  });
}

async function pumpSendQueue() {
  if (state.activeSendCount >= MAX_PARALLEL_SENDS) return;
  while (state.activeSendCount < MAX_PARALLEL_SENDS && state.sendWaitQueue.length) {
    const fileId = state.sendWaitQueue.shift();
    const transfer = state.transfers.get(fileId);
    if (!transfer || transfer.status === "declined" || transfer.status === "finished") {
      continue;
    }
    state.activeSendCount += 1;
    streamFileChunks(transfer)
      .catch((err) => {
        const reason = err?.message || "Unknown streaming failure";
        updateTransfer(fileId, { status: "failed", reason });
        showToast(`Failed: ${transfer.fileName} (${reason})`, "error");
      })
      .finally(() => {
        state.activeSendCount -= 1;
        pumpSendQueue();
      });
  }
}

function initActions() {
  els.acceptIncomingBtn.addEventListener("click", () => respondIncoming(true));
  els.rejectIncomingBtn.addEventListener("click", () => respondIncoming(false));
  els.acceptAllIncomingBtn?.addEventListener("click", () => {
    respondAllIncoming(true).catch((err) => {
      showToast(`Accept all failed: ${err?.message || "unknown"}`, "error");
    });
  });
  els.rejectAllIncomingBtn?.addEventListener("click", () => {
    respondAllIncoming(false).catch((err) => {
      showToast(`Reject all failed: ${err?.message || "unknown"}`, "error");
    });
  });

  els.sendBtn.addEventListener("click", () => {
    showToast("Send clicked", "info", 900);
    if (!state.selectedFiles.length) {
      showToast("Pick one or more files first", "error");
      return;
    }
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      showToast("Cannot send: socket is offline", "error", 4000);
      return;
    }
    const to = els.targetDevice.value;
    if (!to) {
      showToast("No target device selected (connect another device first)", "error", 4000);
      return;
    }
    if (to === state.clientId) {
      showToast("Target device is this same device. Waiting for other device...", "error", 4500);
      return;
    }
    const others = state.devices.filter((d) => d.id !== state.clientId);
    if (!others.some((d) => d.id === to)) {
      showToast("Target device is stale/offline. Re-select the device.", "error", 4500);
      renderDevices();
      return;
    }
    showToast(`Queueing ${state.selectedFiles.length} file(s)`, "info", 1400);
    try {
      for (const file of state.selectedFiles) {
        const fileId = typeof crypto?.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const chunkSize = resolveChunkSize(file.size);
      const totalChunks = Math.ceil(file.size / chunkSize);
        createTransfer({
          id: fileId,
          fileName: file.name,
          size: file.size,
          type: file.type,
          to,
          direction: "out",
          status: "pending",
          file,
        chunkSize,
        });
        showToast(`Sending offer: ${file.name}`, "info", 1200);
        const ok = sendJson({
          type: "file_offer",
          to,
          file: {
            id: fileId,
            name: file.name,
            size: file.size,
            type: file.type,
            chunkSize,
            totalChunks,
          },
        });
        if (!ok) {
          updateTransfer(fileId, { status: "failed", reason: "Socket send failed" });
          showToast(`Failed to send offer: ${file.name}`, "error");
          continue;
        }
        const timeoutId = window.setTimeout(() => {
          const t = state.transfers.get(fileId);
          if (!t || !["pending", "waiting_accept"].includes(t.status)) return;
          updateTransfer(fileId, {
            status: "failed",
            reason: "No response from receiver (timeout)",
          });
          showToast(`No acceptance from receiver for ${file.name}`, "error");
          state.offerTimeouts.delete(fileId);
        }, 15000);
        state.offerTimeouts.set(fileId, timeoutId);
      }
    } catch (err) {
      showToast(`Send flow crashed: ${err?.message || "unknown error"}`, "error", 6000);
    }
    setProgress(0, "Waiting for receiver acceptance...");
  });
}

async function bootstrap() {
  state.resolvedDeviceName = await resolveActualDeviceName();
  await loadConnectionInfo();
  initAppearance();
  initReceivePreference();
  connectSocket();
  initDropZone();
  initActions();
  renderQueue();
  setSourceBytes(0, 0);
  if (window.lucide && typeof window.lucide.createIcons === "function") {
    window.lucide.createIcons();
  }
}

bootstrap().catch(() => {
  showToast("Failed to bootstrap app", "error");
});

window.addEventListener("error", (event) => {
  showToast(`JS error: ${event.message}`, "error", 6000);
});

window.addEventListener("unhandledrejection", (event) => {
  const reason = event?.reason?.message || String(event?.reason || "Promise rejected");
  showToast(`Async error: ${reason}`, "error", 6000);
});
