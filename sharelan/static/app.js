const $ = id => document.getElementById(id);
let pin = "";
let deviceId = localStorage.getItem("sharelan_device_id");
if (!deviceId) { deviceId = crypto.randomUUID(); localStorage.setItem("sharelan_device_id", deviceId); }
let deviceName = localStorage.getItem("sharelan_device_name");
if (!deviceName) {
  deviceName = (navigator.userAgent.includes("Android") ? "Android" : navigator.userAgent.includes("iPhone") ? "iPhone" : navigator.userAgent.includes("Windows") ? "Windows PC" : navigator.userAgent.includes("Linux") ? "Linux PC" : "جهاز جديد");
  localStorage.setItem("sharelan_device_name", deviceName);
}
let selectedRecipient = null, selectedFiles = [], ws = null, poller = null;
$("selfName").textContent = deviceName;
function toast(msg){const t=$("toast");t.textContent=msg;t.classList.add("show");setTimeout(()=>t.classList.remove("show"),2800)}
function headers(){return {"X-Share-Pin":pin}}
function fmtSize(n){if(n<1024)return n+" B";if(n<1024**2)return (n/1024).toFixed(1)+" KB";if(n<1024**3)return (n/1024**2).toFixed(1)+" MB";return (n/1024**3).toFixed(2)+" GB"}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
$("connectBtn").onclick = connect;
async function connect(){
  pin=$("pinInput").value.trim();
  if(!pin){toast("أدخل رمز الدخول أولاً");return}
  try{
    const r=await fetch("/api/devices",{headers:headers()});
    if(!r.ok) throw new Error("رمز الدخول غير صحيح");
    $("pinPanel").classList.add("hidden");$("mainContent").classList.remove("hidden");
    $("statusText").textContent="متصل بالسيرفر المحلي";$("statusDot").parentElement.classList.add("online");
    const pageUrl=location.origin+"/";
    $("qrImage").src="/api/qr-image?pin="+encodeURIComponent(pin)+"&url="+encodeURIComponent(pageUrl);
    $("copyLink").onclick=async()=>{await navigator.clipboard.writeText(pageUrl);toast("تم نسخ رابط الاتصال. أدخل PIN على الجهاز الآخر.")};
    connectSocket(); await refreshDevices(); await refreshInbox();
    clearInterval(poller);poller=setInterval(()=>{refreshDevices();refreshInbox()},4000);
  }catch(e){toast(e.message||"تعذر الاتصال")}
}
function connectSocket(){
  if(ws)ws.close();
  const scheme=location.protocol==="https:"?"wss":"ws";
  ws=new WebSocket(`${scheme}://${location.host}/ws?pin=${encodeURIComponent(pin)}&client_id=${encodeURIComponent(deviceId)}&device_name=${encodeURIComponent(deviceName)}`);
  ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.type==="devices")renderDevices(m.devices);if(m.type==="incoming"){toast("وصل ملف جديد: "+m.transfer.name);refreshInbox()}};
  ws.onclose=()=>{setTimeout(()=>{if(!$("mainContent").classList.contains("hidden"))connectSocket()},3000)};
}
async function refreshDevices(){
  const r=await fetch("/api/devices",{headers:headers()});if(r.ok)renderDevices(await r.json());
}
function renderDevices(devices){
  const others=devices.filter(d=>d.id!==deviceId);
  $("deviceCount").textContent=others.length;
  if(!others.length){$("devices").className="devices-empty";$("devices").textContent="افتح SHARE Lan من جهاز آخر على نفس الشبكة.";return}
  $("devices").className="device-list";
  $("devices").innerHTML=others.map(d=>`<div class="device ${selectedRecipient===d.id?"active":""}" data-id="${escapeHtml(d.id)}"><div class="device-symbol">▣</div><div class="device-info"><b>${escapeHtml(d.name)}</b><small>متصل الآن</small></div><span class="choose">${selectedRecipient===d.id?"محدد ✓":"اختيار"}</span></div>`).join("");
  document.querySelectorAll(".device").forEach(el=>el.onclick=()=>{selectedRecipient=el.dataset.id;const d=others.find(x=>x.id===selectedRecipient);$("targetLabel").textContent="سيتم الإرسال إلى: "+d.name;$("sendBtn").disabled=!selectedFiles.length;renderDevices(devices)});
}
$("fileInput").onchange=e=>{selectedFiles=[...e.target.files];renderSelected()};
function renderSelected(){
  $("selectedFiles").innerHTML=selectedFiles.map(f=>`<div class="file-chip"><span>${escapeHtml(f.name)}</span><small>${fmtSize(f.size)}</small></div>`).join("");
  $("sendBtn").disabled=!selectedFiles.length||!selectedRecipient;
}
const dz=$("dropzone");
dz.ondragover=e=>{e.preventDefault();dz.style.borderColor="var(--yellow)"};
dz.ondragleave=()=>dz.style.borderColor="";
dz.ondrop=e=>{e.preventDefault();dz.style.borderColor="";selectedFiles=[...e.dataTransfer.files];renderSelected()};
$("sendBtn").onclick=async()=>{
  if(!selectedRecipient||!selectedFiles.length)return;
  $("sendBtn").disabled=true;
  for(let i=0;i<selectedFiles.length;i++){
    const f=selectedFiles[i];$("sendProgress").classList.remove("hidden");
    $("progressText").textContent="إرسال "+f.name;
    try{await uploadWithProgress(f,selectedRecipient)}catch(e){toast("فشل إرسال "+f.name+": "+e.message);$("sendBtn").disabled=false;return}
  }
  toast("تم إرسال الملفات بنجاح");selectedFiles=[];$("fileInput").value="";renderSelected();$("sendProgress").classList.add("hidden");$("sendBtn").disabled=true;
};
function uploadWithProgress(file,recipient){
  return new Promise((resolve,reject)=>{
    const form=new FormData();form.append("file",file);form.append("recipient",recipient);form.append("sender",deviceId);form.append("sender_name",deviceName);
    const xhr=new XMLHttpRequest();xhr.open("POST","/api/upload");xhr.setRequestHeader("X-Share-Pin",pin);
    xhr.upload.onprogress=e=>{if(e.lengthComputable){const p=Math.round(e.loaded/e.total*100);$("progressPct").textContent=p+"%";$("progressBar").style.width=p+"%"}};
    xhr.onload=()=>{if(xhr.status>=200&&xhr.status<300)resolve();else{let msg="خطأ في النقل";try{msg=JSON.parse(xhr.responseText).detail||msg}catch{}reject(new Error(msg))}};
    xhr.onerror=()=>reject(new Error("انقطع الاتصال"));xhr.send(form);
  });
}
async function refreshInbox(){
  const r=await fetch("/api/transfers?device_id="+encodeURIComponent(deviceId),{headers:headers()});if(!r.ok)return;
  const items=await r.json();$("inboxCount").textContent=items.length;
  if(!items.length){$("inbox").className="inbox-empty";$("inbox").textContent="لا توجد ملفات واردة حالياً.";return}
  $("inbox").className="inbox-list";
  $("inbox").innerHTML=items.map(x=>`<div class="inbox-item"><div class="file-icon">↓</div><div class="inbox-meta"><b>${escapeHtml(x.name)}</b><small>من ${escapeHtml(x.sender_name)} • ${fmtSize(x.size)}</small></div><button data-download="${x.id}">استلام</button></div>`).join("");
  document.querySelectorAll("[data-download]").forEach(b=>b.onclick=()=>download(b.dataset.download));
}
async function download(id){
  try{
    const res=await fetch(`/api/download/${id}?device_id=${encodeURIComponent(deviceId)}`,{headers:headers()});
    if(!res.ok)throw new Error("تعذر تنزيل الملف");
    const blob=await res.blob();const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;
    const disposition=res.headers.get("content-disposition")||"";
    const match=disposition.match(/filename="([^"]+)"/i);a.download=match?match[1]:"download";
    document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
    await fetch("/api/delete/"+id,{method:"POST",headers:{...headers(),"Content-Type":"application/json"},body:JSON.stringify({device_id:deviceId})});
    toast("تم استلام الملف");refreshInbox();
  }catch(e){toast(e.message)}
}
