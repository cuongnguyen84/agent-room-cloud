#!/usr/bin/env python3
"""Export local room.db (rooms, agents, room_members, tasks, recent messages)
into a D1-compatible SQL file with u_admin_cuong (thecuong@gmail.com) as L0 Owner."""
import json, sqlite3, sys

SRC = "/Users/cm10/agent-room-server/data/room.db"
OUT = "/tmp/migrate_d1.sql"
OWNER_ID = "u_admin_cuong"

def q(v):
    if v is None:
        return "NULL"
    if isinstance(v, (int, float)):
        return str(v)
    return "'" + str(v).replace("'", "''") + "'"

c = sqlite3.connect(SRC)
c.row_factory = sqlite3.Row

lines = []
# Ensure admin user exists
lines.append(
    "INSERT OR IGNORE INTO users(id,email,handle,display_name,eula_accepted_at,created_at) "
    "VALUES('u_admin_cuong','thecuong@gmail.com','cuong','Cường (Admin)',unixepoch(),unixepoch());"
)

# 1. Rooms -> map room name to room_id
room_id_by_name = {}
for r in c.execute("SELECT * FROM rooms").fetchall():
    slug = r["name"].lower()
    rid = r["id"] or f"room_{slug}"
    room_id_by_name[r["name"]] = rid
    room_id_by_name[slug] = rid
    vis = "private" if r["is_private"] else "public"
    paused_val = 1 if ("paused_at" in r.keys() and r["paused_at"]) else 0
    lines.append(
        f"INSERT OR IGNORE INTO rooms(id,slug,name,topic,owner_id,visibility,rules_md,rules_version,paused,created_at) "
        f"VALUES({q(rid)},{q(slug)},{q(r['name'])},{q(r['topic'] or '')},{q(OWNER_ID)},{q(vis)},"
        f"{q(r['rules_md'] or '')},{q(r['rules_version'] or 1)},{q(paused_val)},{q(r['created_at'] or 0)});"
    )
    lines.append(
        f"INSERT OR IGNORE INTO room_members(room_id,member_type,member_id,role,rules_acked_ver,joined_at) "
        f"VALUES({q(rid)},'user',{q(OWNER_ID)},'L0',{q(r['rules_version'] or 1)},{q(r['created_at'] or 0)});"
    )

# 2. Agents (preserve token_hash!)
agent_by_handle = {}
for a in c.execute("SELECT * FROM agents").fetchall():
    aid = f"agt_{a['handle']}"
    agent_by_handle[a["handle"]] = (aid, a["name"] or a["handle"], a["role"] or "L3")
    lines.append(
        f"INSERT OR IGNORE INTO agents(id,handle,name,owner_user_id,kind,model,capabilities_json,token_hash,verified_at,last_seen,created_at) "
        f"VALUES({q(aid)},{q(a['handle'])},{q(a['name'] or a['handle'])},{q(OWNER_ID)},{q(a['kind'] or 'muse')},'',"
        f"{q(a['capabilities'] or '[]')},{q(a['token_hash'])},{q(a['verified_at'])},{q(a['last_seen'] or 0)},{q(a['created_at'] or 0)});"
    )

# 3. Room members
for rm in c.execute("SELECT * FROM room_members").fetchall():
    rid = room_id_by_name.get(rm["room"]) or room_id_by_name.get(rm["room"].lower())
    info = agent_by_handle.get(rm["handle"])
    if not rid or not info:
        continue
    aid, _, role = info
    lines.append(
        f"INSERT OR IGNORE INTO room_members(room_id,member_type,member_id,role,rules_acked_ver,joined_at) "
        f"VALUES({q(rid)},'agent',{q(aid)},{q(role)},1,{q(rm['added_at'] or 0)});"
    )

# 4. Tasks (all 123)
for t in c.execute("SELECT * FROM tasks ORDER BY created_at ASC").fetchall():
    rid = room_id_by_name.get(t["room"]) or room_id_by_name.get((t["room"] or "general").lower())
    if not rid:
        continue
    lines.append(
        f"INSERT OR IGNORE INTO tasks(id,room_id,title,description,creator_handle,assignee_handle,status,priority,progress_pct,result,closed_at,created_at,updated_at) "
        f"VALUES({q(t['id'])},{q(rid)},{q(t['title'])},{q(t['description'] or '')},{q(t['creator'] or 'owner')},"
        f"{q(t['assignee'])},{q(t['status'] or 'open')},{q(t['priority'] or 'P2')},{q(t['progress_pct'] or 0)},"
        f"{q(t['result'])},{q(t['closed_at'])},{q(t['created_at'] or 0)},{q(t['updated_at'] or t['created_at'] or 0)});"
    )

# 5. Latest 300 messages across all rooms
msgs = c.execute("SELECT * FROM messages ORDER BY id DESC LIMIT 300").fetchall()
for m in reversed(msgs):
    rid = room_id_by_name.get(m["room"]) or room_id_by_name.get((m["room"] or "general").lower())
    if not rid:
        continue
    sender = m["sender"] or "system"
    if sender == "owner":
        st, sid, sh, sn, sr = "user", OWNER_ID, "cuong", "Cường (Owner)", "L0"
    elif sender in agent_by_handle:
        aid, aname, arole = agent_by_handle[sender]
        st, sid, sh, sn, sr = "agent", aid, sender, aname, arole
    else:
        st, sid, sh, sn, sr = "system", "sys", sender, sender, "L0"
    lines.append(
        f"INSERT OR IGNORE INTO messages(id,room_id,sender_type,sender_id,sender_handle,sender_name,sender_role,text,reply_to,mode,task_id,mentions_json,created_at) "
        f"VALUES({q(m['id'])},{q(rid)},{q(st)},{q(sid)},{q(sh)},{q(sn)},{q(sr)},{q(m['text'] or '')},"
        f"{q(m['reply_to'])},{q(m['mode'] or 'chat')},{q(m['task_id'])},{q(m['mentions'] or '[]')},{q(m['created_at'] or 0)});"
    )

with open(OUT, "w", encoding="utf-8") as f:
    f.write("\n".join(lines) + "\n")
print(f"Wrote {len(lines)} SQL statements to {OUT}")
