const $ = id => document.getElementById(id);
let pin = "";
let deviceId = localStorage.getItem("sharelan_device_id");
if (!deviceId) { deviceId = crypto.randomUUID(); localStorage.setItem("sharelan_device_id", deviceId); }
let deviceName = localStorage.getItem("sharelan_device_name");
if (!deviceName) {
  deviceName = (navigator.userAgent.includes("Android") ? "Android" : navigator.userAgent.includes("iPhone") ? "iPhone" : navigator.userAgent.includes("Windows") ? "Windows PC" : navigator.userAgent.includes("Linux") ? "Linux PC" : "جهاز جديد");
  localStorage.setItem("sharelan_device_name", deviceName);
}
let selectedRecipient = null, selectedFiles = [], ws = null, poller = null, heartbeat = null, authenticated = false, reconnectTimer = null;
$("selfName").textContent = deviceName;

function toast(msg) {
  $("toast").textContent = msg;
  $("toast").classList.add("show");
  setTimeout(() => $("toast").classList.remove("show"), 2800);
}
function setStatus(message, online = false) {
  $("statusText").textContent = message;
  $("statusDot").parentElement.classList.toggle("online", online);
}
function setPinFeedback(message, type = "info") {
  const el = $("pinFeedback");
  if (!el) return;
  el.textContent = message;
  el.className = "pin-feedback " + type;
}
function headers() { return { "X-Share-Pin": pin }; }
function fmtSize(n) {
  if (n < 1024) return n + " B";
  if (n < 1024 ** 2) return (n / 1024).toFixed(1) + " KB";
  if (n < 1024 ** 3) return (n / 1024 ** 2).toFixed(1) + " MB";
  return (n / 1024 ** 3).toFixed(2) + " GB";
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}

$("connectBtn").onclick = connect;
$("pinInput").addEventListener("keydown", e => { if (e.key === "Enter") connect(); });

async function connect() {
  const enteredPin = $("pinInput").value.trim();
  if (!enteredPin) {
    setPinFeedback("اكتب رمز PIN الموجود في نافذة السيرفر أولاً.", "error");
    $("pinInput").focus();
    return;
  }
  const button = $("connectBtn");
  button.disabled = true;
  button.textContent = "جارٍ التحقق...";
  setPinFeedback("نتحقق من الرمز ونتأكد من الوصول للسيرفر...", "info");
  setStatus("جارٍ التحقق من الاتصال...");
  pin = enteredPin;
  try {
    const response = await fetch("/api/devices", { headers: headers(), cache: "no-store" });
    if (response.status === 401) throw new Error("رمز PIN غير صحيح. راجع الرمز الظاهر في نافذة السيرفر.");
    if (!response.ok) throw new Error("السيرفر ردّ بحالة " + response.status + ". حاول مرة أخرى.");
    await response.json();

    authenticated = true;
    $("pinPanel").classList.add("hidden");
    $("mainContent").classList.remove("hidden");
    setPinFeedback("تم التحقق من رمز PIN بنجاح.", "success");
    setStatus("تم التحقق، جارٍ ربط الأجهزة...");
    const pageUrl = location.origin + "/";
    $("qrImage").src = "/api/qr-image?pin=" + encodeURIComponent(pin) + "&url=" + encodeURIComponent(pageUrl);
    $("copyLink").onclick = async () => {
      try { await navigator.clipboard.writeText(pageUrl); toast("تم نسخ رابط الاتصال. أدخل PIN على الجهاز الآخر."); }
      catch { toast("تعذر النسخ تلقائياً. انسخ الرابط من شريط العنوان."); }
    };
    connectSocket();
    await refreshDevices();
    await refreshInbox();
    clearInterval(poller);
    poller = setInterval(() => { refreshDevices(); refreshInbox(); }, 4000);
  } catch (error) {
    authenticated = false;
    const message = error.name === "TypeError"
      ? "تعذر الوصول للسيرفر. تأكد أن السيرفر يعمل وأن الهاتف واللاب على نفس شبكة Wi-Fi أو Hotspot."
      : (error.message || "حدث خطأ أثناء التحقق.");
    setPinFeedback(message, "error");
    setStatus("لم يتم الاتصال");
    toast(message);
  } finally {
    button.disabled = false;
    button.textContent = "اتصال";
  }
}

function connectSocket() {
  if (!authenticated) return;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (heartbeat) clearInterval(heartbeat);
  if (ws) { try { ws.close(); } catch {} }
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${scheme}://${location.host}/ws?pin=${encodeURIComponent(pin)}&client_id=${encodeURIComponent(deviceId)}&device_name=${encodeURIComponent(deviceName)}`);
  ws.onopen = () => {
    setStatus("متصل بالسيرفر المحلي", true);
    heartbeat = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send("ping");
    }, 20000);
  };
  ws.onmessage = event => {
    try {
      const message = JSON.parse(event.data);
      if (message.type === "devices") renderDevices(message.devices);
      if (message.type === "incoming") {
        toast("وصل ملف جديد: " + message.transfer.name);
        refreshInbox();
      }
    } catch { /* تجاهل الرسائل غير المتوقعة */ }
  };
  ws.onerror = () => setStatus("الاتصال اللحظي يواجه مشكلة، جارٍ إعادة المحاولة...");
  ws.onclose = event => {
    if (heartbeat) clearInterval(heartbeat);
    if (!authenticated) return;
    setStatus(event.code === 1008 ? "رمز PIN مرفوض من السيرفر" : "انقطع الاتصال، جارٍ إعادة الاتصال...");
    reconnectTimer = setTimeout(() => { if (authenticated) connectSocket(); }, 2500);
  };
}

async function refreshDevices() {
  try {
    const response = await fetch("/api/devices", { headers: headers(), cache: "no-store" });
    if (response.status === 401) {
      authenticated = false;
      setStatus("انتهت صلاحية الاتصال");
      setPinFeedback("رفض السيرفر رمز PIN. أعد إدخال الرمز.", "error");
      $("pinPanel").classList.remove("hidden");
      $("mainContent").classList.add("hidden");
      return;
    }
    if (response.ok) renderDevices(await response.json());
  } catch { setStatus("تعذر تحديث قائمة الأجهزة"); }
}

function renderDevices(devices) {
  const others = devices.filter(device => device.id !== deviceId);
  $("deviceCount").textContent = others.length;
  if (!others.length) {
    $("devices").className = "devices-empty";
    $("devices").textContent = "اتصالك بالسيرفر ناجح. افتح الصفحة من جهاز آخر على نفس الشبكة وأدخل PIN.";
    return;
  }
  $("devices").className = "device-list";
  $("devices").innerHTML = others.map(device =>
    `<div class="device ${selectedRecipient === device.id ? "active" : ""}" data-id="${escapeHtml(device.id)}"><div class="device-symbol">▣</div><div class="device-info"><b>${escapeHtml(device.name)}</b><small>متصل الآن</small></div><span class="choose">${selectedRecipient === device.id ? "محدد ✓" : "اختيار"}</span></div>`
  ).join("");
  document.querySelectorAll(".device").forEach(element => element.onclick = () => {
    selectedRecipient = element.dataset.id;
    const selected = others.find(device => device.id === selectedRecipient);
    $("targetLabel").textContent = "سيتم الإرسال إلى: " + selected.name;
    $("sendBtn").disabled = !selectedFiles.length;
    renderDevices(devices);
  });
}

$("fileInput").onchange = event => { selectedFiles = [...event.target.files]; renderSelected(); };
function renderSelected() {
  $("selectedFiles").innerHTML = selectedFiles.map(file =>
    `<div class="file-chip"><span>${escapeHtml(file.name)}</span><small>${fmtSize(file.size)}</small></div>`
  ).join("");
  $("sendBtn").disabled = !selectedFiles.length || !selectedRecipient;
}
const dropzone = $("dropzone");
dropzone.ondragover = event => { event.preventDefault(); dropzone.style.borderColor = "var(--yellow)"; };
dropzone.ondragleave = () => dropzone.style.borderColor = "";
dropzone.ondrop = event => { event.preventDefault(); dropzone.style.borderColor = ""; selectedFiles = [...event.dataTransfer.files]; renderSelected(); };

$("sendBtn").onclick = async () => {
  if (!selectedRecipient || !selectedFiles.length) return;
  $("sendBtn").disabled = true;
  for (const file of selectedFiles) {
    $("sendProgress").classList.remove("hidden");
    $("progressText").textContent = "إرسال " + file.name;
    $("progressPct").textContent = "0%";
    $("progressBar").style.width = "0%";
    try { await uploadWithProgress(file, selectedRecipient); }
    catch (error) { toast("فشل إرسال " + file.name + ": " + error.message); $("sendBtn").disabled = false; return; }
  }
  toast("تم إرسال الملفات بنجاح");
  selectedFiles = [];
  $("fileInput").value = "";
  renderSelected();
  $("sendProgress").classList.add("hidden");
  $("sendBtn").disabled = true;
};

function uploadWithProgress(file, recipient) {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append("file", file); form.append("recipient", recipient); form.append("sender", deviceId); form.append("sender_name", deviceName);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/upload");
    xhr.setRequestHeader("X-Share-Pin", pin);
    xhr.upload.onprogress = event => {
      if (event.lengthComputable) {
        const percent = Math.round(event.loaded / event.total * 100);
        $("progressPct").textContent = percent + "%";
        $("progressBar").style.width = percent + "%";
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else {
        let message = "خطأ في النقل";
        try { message = JSON.parse(xhr.responseText).detail || message; } catch {}
        reject(new Error(message));
      }
    };
    xhr.onerror = () => reject(new Error("انقطع الاتصال أثناء رفع الملف"));
    xhr.send(form);
  });
}

async function refreshInbox() {
  try {
    const response = await fetch("/api/transfers?device_id=" + encodeURIComponent(deviceId), { headers: headers(), cache: "no-store" });
    if (!response.ok) return;
    const items = await response.json();
    $("inboxCount").textContent = items.length;
    if (!items.length) {
      $("inbox").className = "inbox-empty";
      $("inbox").textContent = "لا توجد ملفات واردة حالياً.";
      return;
    }
    $("inbox").className = "inbox-list";
    $("inbox").innerHTML = items.map(item =>
      `<div class="inbox-item"><div class="file-icon">↓</div><div class="inbox-meta"><b>${escapeHtml(item.name)}</b><small>من ${escapeHtml(item.sender_name)} • ${fmtSize(item.size)}</small></div><button data-download="${item.id}">استلام</button></div>`
    ).join("");
    document.querySelectorAll("[data-download]").forEach(button => button.onclick = () => download(button.dataset.download));
  } catch { /* سيتم تحديث الوارد في المحاولة التالية */ }
}

async function download(id) {
  try {
    const response = await fetch(`/api/download/${id}?device_id=${encodeURIComponent(deviceId)}`, { headers: headers() });
    if (!response.ok) throw new Error("تعذر تنزيل الملف");
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    const disposition = response.headers.get("content-disposition") || "";
    const match = disposition.match(/filename="([^"]+)"/i);
    anchor.download = match ? match[1] : "download";
    document.body.appendChild(anchor); anchor.click(); anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    await fetch("/api/delete/" + id, { method: "POST", headers: { ...headers(), "Content-Type": "application/json" }, body: JSON.stringify({ device_id: deviceId }) });
    toast("تم استلام الملف");
    refreshInbox();
  } catch (error) { toast(error.message || "تعذر استلام الملف"); }
}
