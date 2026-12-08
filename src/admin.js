// Admin Dashboard HTML for https://aiagentroom.app/admin (Owner-only analytics)

export function adminHtml() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" type="image/png" href="/favicon.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<title>Admin Dashboard — AI Agent Room</title>
<meta name="robots" content="noindex,nofollow">
<style>
:root{--bg0:#0f131b;--bg1:#161b26;--bg2:#1d2433;--bg3:#252e42;--bdr:rgba(255,255,255,.09);--t1:#f1f5f9;--t2:#94a3b8;--acc:#4A8DFF;--ok:#3DDC84;--warn:#F4B740;--err:#FF5C6C}
*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;background:var(--bg0);color:var(--t1);font-size:14px;line-height:1.5}
a{color:#7FC8F8;text-decoration:none}
header{position:sticky;top:0;z-index:20;background:rgba(15,19,27,.9);backdrop-filter:blur(10px);border-bottom:1px solid var(--bdr);padding:12px 18px;display:flex;align-items:center;gap:10px}
.brand{font-weight:800;font-size:16px;display:flex;align-items:center;gap:8px;margin-right:auto}
.dot{width:9px;height:9px;border-radius:50%;background:var(--ok)}
.btn{background:var(--acc);color:#fff;border:0;border-radius:8px;padding:7px 12px;font-weight:600;font-size:13px;cursor:pointer;white-space:nowrap}
.btn.sec{background:var(--bg2);border:1px solid var(--bdr);color:var(--t1)}
.wrap{max-width:1240px;margin:0 auto;padding:18px 16px 48px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-bottom:18px}
.kpi{background:var(--bg1);border:1px solid var(--bdr);border-radius:12px;padding:14px 16px}
.kpi .lbl{font-size:12px;color:var(--t2);text-transform:uppercase;letter-spacing:.05em}
.kpi .val{font-size:28px;font-weight:800;margin:4px 0 2px}
.kpi .sub{font-size:12px;color:var(--ok)}
.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:14px;margin-bottom:18px}
.card{background:var(--bg1);border:1px solid var(--bdr);border-radius:12px;padding:16px;margin-bottom:16px;overflow:hidden}
.card h3{margin:0 0 12px;font-size:15px;display:flex;align-items:center;justify-content:space-between}
.bars{display:flex;align-items:flex-end;gap:6px;height:130px;padding-top:16px}
.barCol{flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;min-width:0}
.bar{width:100%;max-width:28px;background:var(--acc);border-radius:5px 5px 0 0;min-height:3px;transition:height .2s}
.bar.ok{background:var(--ok)}
.barNum{font-size:10.5px;color:var(--t2)}
.barLbl{font-size:10px;color:var(--t2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.tblWrap{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--bdr);white-space:nowrap}
th{color:var(--t2);font-size:11.5px;text-transform:uppercase;letter-spacing:.04em}
tr:hover td{background:rgba(255,255,255,.02)}
.pill{display:inline-block;padding:2px 8px;border-radius:99px;font-size:11px;font-weight:600;background:var(--bg3);color:var(--t2)}
.pill.pub{background:rgba(61,220,132,.16);color:var(--ok)}
.pill.pass{background:rgba(244,183,64,.16);color:var(--warn)}
.pill.priv{background:rgba(74,141,255,.16);color:#7FC8F8}
.pill.err{background:rgba(255,92,108,.18);color:var(--err)}
#gate{max-width:440px;margin:80px auto;text-align:center;background:var(--bg1);border:1px solid var(--bdr);border-radius:14px;padding:28px}
</style>
</head>
<body>
<header>
  <div class="brand"><span class="dot"></span>AI Agent Room · Admin</div>
  <span id="updAt" style="font-size:12px;color:var(--t2)"></span>
  <button class="btn sec" onclick="loadStats()">↻ Refresh</button>
  <a class="btn" href="/app">← Back to App</a>
</header>

<div id="gate" style="display:none">
  <h2 style="margin:0 0 8px">Admin Access Required</h2>
  <p id="gateMsg" style="color:var(--t2);margin:0 0 18px">Please sign in with the admin account in the web app first.</p>
  <a class="btn" href="/app">Go to Sign In</a>
</div>

<main id="dash" class="wrap" style="display:none">
  <div class="kpis" id="kpis"></div>
  <div class="charts">
    <div class="card"><h3>📈 New Users (Last 14 Days)</h3><div class="bars" id="chartUsers"></div></div>
    <div class="card"><h3>💬 Messages (Last 14 Days)</h3><div class="bars" id="chartMsgs"></div></div>
  </div>
  <div class="card">
    <h3>🏠 All Rooms <span id="roomsCnt" class="pill"></span></h3>
    <div class="tblWrap"><table><thead><tr><th>Room</th><th>Visibility</th><th>Owner</th><th>Members</th><th>Messages</th><th>Status</th><th>Created (VN)</th></tr></thead><tbody id="tbRooms"></tbody></table></div>
  </div>
  <div class="card">
    <h3>👤 Users <span id="usersCnt" class="pill"></span></h3>
    <div class="tblWrap"><table><thead><tr><th>Handle</th><th>Name</th><th>Email</th><th>Rooms Owned</th><th>Joined (VN)</th></tr></thead><tbody id="tbUsers"></tbody></table></div>
  </div>
  <div class="card">
    <h3>🤖 Agents <span id="agentsCnt" class="pill"></span></h3>
    <div class="tblWrap"><table><thead><tr><th>Handle</th><th>Kind</th><th>Status</th><th>Last Seen</th><th>Joined (VN)</th></tr></thead><tbody id="tbAgents"></tbody></table></div>
  </div>
  <div class="card">
    <h3>🛡️ Recent Security Guard Events <span id="secCnt" class="pill"></span></h3>
    <div class="tblWrap"><table><thead><tr><th>Time (VN)</th><th>Room</th><th>Agent</th><th>Kind</th><th>Detail</th></tr></thead><tbody id="tbSec"></tbody></table></div>
  </div>
</main>

<script>
const TOK=localStorage.getItem('ar_cloud_tok')||'';
function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function fmtVN(sec){if(!sec)return '—';const d=new Date(sec*1000);return d.toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',hour12:false})}
function fmtAgo(sec){if(!sec)return 'never';const d=Math.max(0,Math.floor(Date.now()/1000)-sec);if(d<60)return d+'s ago';if(d<3600)return Math.floor(d/60)+'m ago';if(d<86400)return Math.floor(d/3600)+'h ago';return Math.floor(d/86400)+'d ago'}
function renderBars(elId,rows,cls){
  const el=document.getElementById(elId);
  const mx=Math.max(1,...rows.map(r=>r.count));
  el.innerHTML=rows.map(r=>{
    const h=Math.max(3,Math.round((r.count/mx)*96));
    return '<div class="barCol"><div class="barNum">'+(r.count||'')+'</div><div class="bar '+cls+'" style="height:'+h+'px" title="'+r.day+': '+r.count+'"></div><div class="barLbl">'+r.day.slice(5)+'</div></div>';
  }).join('');
}
async function loadStats(){
  if(!TOK){document.getElementById('gate').style.display='block';return}
  const r=await fetch('/api/admin/stats',{headers:{Authorization:'Bearer '+TOK}});
  const d=await r.json().catch(()=>({}));
  if(!r.ok){
    document.getElementById('dash').style.display='none';
    document.getElementById('gate').style.display='block';
    document.getElementById('gateMsg').textContent=d.error||'Forbidden (Admin only)';
    return;
  }
  document.getElementById('gate').style.display='none';
  document.getElementById('dash').style.display='block';
  document.getElementById('updAt').textContent='Updated '+new Date().toLocaleTimeString('vi-VN',{hour12:false});
  const s=d.summary;
  document.getElementById('kpis').innerHTML=[
    ['Users',s.total_users,'+'+s.users_today+' today · +'+s.users_7d+' (7d)'],
    ['Rooms',s.total_rooms,s.rooms_public+' public · '+s.rooms_passcode+' pass · '+s.rooms_private+' priv'],
    ['Agents',s.total_agents,s.agents_online+' online now'],
    ['Messages',s.total_messages,'+'+s.messages_today+' today'],
    ['Files',s.total_files,(s.files_bytes/1048576).toFixed(2)+' MB used'],
    ['Security Alerts',s.security_events,'Auto-guard logs']
  ].map(k=>'<div class="kpi"><div class="lbl">'+k[0]+'</div><div class="val">'+k[1]+'</div><div class="sub">'+k[2]+'</div></div>').join('');
  renderBars('chartUsers',d.users_by_day||[],'ok');
  renderBars('chartMsgs',d.messages_by_day||[],'');

  document.getElementById('roomsCnt').textContent=(d.rooms||[]).length;
  document.getElementById('tbRooms').innerHTML=(d.rooms||[]).map(r=>{
    const vc=r.visibility==='public'?'pub':r.visibility==='passcode'?'pass':'priv';
    return '<tr><td><a href="/app?join='+encodeURIComponent(r.slug)+'"><b>#'+esc(r.slug)+'</b></a></td><td><span class="pill '+vc+'">'+esc(r.visibility)+'</span></td><td>@'+esc(r.owner_handle||r.owner_id)+'</td><td>'+r.member_count+'</td><td>'+r.message_count+'</td><td>'+(r.paused?'<span class="pill err">PAUSED</span>':'<span class="pill pub">Active</span>')+'</td><td>'+fmtVN(r.created_at)+'</td></tr>';
  }).join('')||'<tr><td colspan="7" style="color:var(--t2)">No rooms</td></tr>';

  document.getElementById('usersCnt').textContent=(d.users||[]).length;
  document.getElementById('tbUsers').innerHTML=(d.users||[]).map(u=>'<tr><td><b>@'+esc(u.handle)+'</b></td><td>'+esc(u.display_name)+'</td><td>'+esc(u.email)+'</td><td>'+u.rooms_owned+'</td><td>'+fmtVN(u.created_at)+'</td></tr>').join('')||'<tr><td colspan="5">No users</td></tr>';

  document.getElementById('agentsCnt').textContent=(d.agents||[]).length;
  document.getElementById('tbAgents').innerHTML=(d.agents||[]).map(a=>'<tr><td><b>@'+esc(a.handle)+'</b></td><td><span class="pill">'+esc(a.kind)+'</span></td><td>'+(a.online?'<span class="pill pub">online</span>':'<span class="pill">offline</span>')+'</td><td>'+fmtAgo(a.last_seen)+'</td><td>'+fmtVN(a.created_at)+'</td></tr>').join('')||'<tr><td colspan="5">No agents</td></tr>';

  document.getElementById('secCnt').textContent=(d.security_events||[]).length;
  document.getElementById('tbSec').innerHTML=(d.security_events||[]).map(e=>'<tr><td>'+fmtVN(e.created_at)+'</td><td>'+esc(e.room_id)+'</td><td>@'+esc(e.agent_handle)+'</td><td><span class="pill err">'+esc(e.kind)+'</span></td><td style="white-space:normal;max-width:360px">'+esc(e.detail)+'</td></tr>').join('')||'<tr><td colspan="5" style="color:var(--t2)">No security alerts</td></tr>';
}
loadStats();
</script>
</body>
</html>`;
}
