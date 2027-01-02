"""Read one scoped operations case. JSON on stdin/stdout (CLI or private systemd socket)."""

import datetime
import hashlib
import json
import re
import sqlite3
import subprocess
import sys
from pathlib import Path
from uuid import UUID

from precedent_index import stamp
from runtime_log_query import runtime_logs

ROOT = Path.home() / "gestaloka-local2"
# Values enter psql as quoted variables; the client cannot supply SQL or Cypher.
QUERY = """
WITH m AS (
 SELECT * FROM npc_memory WHERE world_id=:'world'::uuid AND actor_id=:'actor'::uuid
 AND id=:'case'::uuid AND current AND book IN ('運用AI照会','運用AI裁定')
), scope AS (
 SELECT m.*,q.text AS inquiry_text,coalesce(m.source->>'caseTaskId',step.task_id::text,first_step.task_id::text) AS task,
 coalesce(m.source->>'originalApplication',q.source->>'originalApplication',first.source->>'originalApplication') AS intake,
 coalesce(ref.chat,split_part(ref.task_ref,'.',1)) AS chat,
 CASE WHEN ref.chat IS NULL THEN split_part(ref.task_ref,'.',2)
 WHEN ref.chat=m.source->>'confirmedChat' THEN m.source->>'confirmedEntry'
 WHEN ref.chat=q.source->>'confirmedChat' THEN q.source->>'confirmedEntry'
 WHEN ref.chat=first.source->>'confirmedChat' THEN first.source->>'confirmedEntry' END AS entry_no
 FROM m LEFT JOIN npc_memory q ON (q.world_id,q.actor_id,q.id,q.version)=
 (m.world_id,m.actor_id,m.id,coalesce((m.source->>'caseVersion')::integer,m.version))
 JOIN npc_memory first ON (first.world_id,first.actor_id,first.id,first.version)=(m.world_id,m.actor_id,m.id,1)
 LEFT JOIN npc_task_step step ON step.world_id=m.world_id AND step.actor_id=m.actor_id
 AND step.id=nullif(q.source->>'requestId','')::uuid
 LEFT JOIN npc_task_step first_step ON first_step.world_id=m.world_id AND first_step.actor_id=m.actor_id
 AND first_step.id=nullif(first.source->>'requestId','')::uuid
 -- A citation in the inquiry is only a pointer. Confirm the actual record and
 -- entry in the SAME scene, visible to the NPC before it submitted the inquiry.
 LEFT JOIN LATERAL (
   SELECT parts[1]||'.'||parts[2] AS ref FROM
   (SELECT parts,count(*) over () AS total FROM regexp_matches(q.text,
     '発言[[:space:]]*([1-9][0-9]{0,17})[.]([1-9][0-9]{0,5})(?![0-9.])','g') AS parts GROUP BY parts) mentions
   JOIN bot_chat cited ON cited.id=parts[1]::bigint AND cited.recorded_at<=q.at
     AND starts_with(step.turn, '['||to_json(cited.session_id::text)::text||',')
   WHERE total=1 AND cited.payload->'entries'->(parts[2]::int-1)->>'input' IS NOT NULL
   AND EXISTS (SELECT FROM bot_record seen JOIN bot_scene origin ON origin.id=seen.scene_id
     WHERE seen.chat_id=cited.id AND seen.actor_id=m.actor_id AND origin.world_id=m.world_id)
 ) citation ON true
 CROSS JOIN LATERAL (SELECT coalesce(m.source->>'confirmedChat',q.source->>'confirmedChat',first.source->>'confirmedChat',
 first.source->>'recordId',q.source->>'recordId') AS chat,coalesce(first_step.outcome->>'taskRef',step.outcome->>'taskRef',citation.ref) AS task_ref) ref
)
SELECT jsonb_build_object('worldId',s.world_id,'caseId',s.id,'version',s.version,'book',s.book,'label',s.label,
 'caseExcerpt',left(s.text,700),'caseAt',s.at,'graph',w.world_id,'actorId',s.actor_id,
 'placeMentioned',CASE WHEN :'place'<>'' THEN position(:'place' in concat_ws(' ',s.text,s.inquiry_text,s.fields::text,s.refs::text,t.terms,t.evidence::text))>0 END,
 'taskId',t.id,'counterpartId',t.counterpart_id,'taskState',t.state,
 'originalSubmission',(SELECT jsonb_build_object('id',a.id,'sender',a.sender,'state',coalesce(a.result->>'state','pending'))
 FROM play_application a WHERE a.world_id=s.world_id AND s.actor_id=ANY(a.recipients)
 AND a.id=nullif(s.intake,'')::uuid),
 'chatId',s.chat,'statements',(SELECT jsonb_agg(jsonb_build_object('speakerId',e->>'actorId','excerpt',e->>'input'))
 FROM bot_record br JOIN bot_chat c ON c.id=br.chat_id JOIN bot_scene scene ON scene.id=br.scene_id AND scene.world_id=s.world_id
 CROSS JOIN LATERAL jsonb_array_elements(c.payload->'entries') WITH ORDINALITY AS entries(e,number)
 WHERE br.actor_id=s.actor_id AND br.chat_id=CASE WHEN s.chat ~ '^[0-9]{1,18}$' THEN s.chat::bigint END
 AND (nullif(s.entry_no,'') IS NULL OR number::text=s.entry_no)
 AND e->>'actorId'<>s.actor_id::text AND e->>'input' IS NOT NULL),
 'memo',(SELECT jsonb_build_object('id',a.id,'sentAt',a.at,'recipients',a.recipients,'state',coalesce(a.result->>'state','pending'),'excerpt',left(a.share->>'text',450))
 FROM npc_task_step step JOIN play_application a ON a.id=step.id AND a.world_id=s.world_id AND a.sender=s.actor_id
 WHERE step.world_id=s.world_id AND step.actor_id=s.actor_id AND step.task_id=t.id
 AND step.outcome->>'command'='memo' AND (:'memo'='' OR step.id=nullif(:'memo','')::uuid)
 ORDER BY step.at DESC,step.id DESC LIMIT 1),
 'transfers',(SELECT jsonb_agg(jsonb_build_object('requestId',x.request_id,'recipient',x.recipient,'label',x.label,'quantity',x.quantity,'ledgerAccepted',x.accepted,
 'recordedQuantity',(SELECT sum(coalesce((item->>'count')::bigint,1)) FROM jsonb_array_elements(coalesce(a.result->'items',step.result->'items',a.share->'items','[]')) item
 WHERE item->>'label'=x.label AND item#>>'{holding,fromId}'=s.actor_id::text AND item#>>'{holding,toId}'=x.recipient::text),
 'pending',a.result IS NULL AND a.id IS NOT NULL AND (a.deadline IS NULL OR a.deadline>now()),
 'outcomes',CASE WHEN a.id IS NOT NULL AND x.recipient=ANY(a.recipients)
 THEN jsonb_build_array(coalesce(a.result->>'state','pending'))
 WHEN r.result#>'{receiving,recipients}' ? x.recipient::text THEN
 (SELECT jsonb_agg(DISTINCT c.payload#>>'{receiptResult,outcome}') FROM bot_chat c
 WHERE c.payload ? 'receiptResult' AND c.payload->'receiptResult'->>'applicationId'=x.request_id::text) END))
 FROM (SELECT * FROM npc_task_transfer WHERE task_id=t.id AND (:'receipt'='' OR request_id=nullif(:'receipt','')::uuid)
 ORDER BY recipient,label,quantity LIMIT 21)x
 LEFT JOIN bot_request r ON r.id=x.request_id AND r.world_id=s.world_id AND r.actor_id=s.actor_id
 LEFT JOIN npc_task_step step ON step.id=x.request_id AND step.world_id=s.world_id AND step.actor_id=s.actor_id
 LEFT JOIN play_application a ON a.id=x.request_id AND a.world_id=s.world_id AND a.sender=s.actor_id),
 'notice',(SELECT jsonb_build_object('id',n.id,'actorId',n.actor_id,'read',n.read) FROM player_notice n
 WHERE n.world_id=s.world_id AND n.id=nullif(s.fields->>'noticeId','')::uuid))
FROM scope s JOIN world_construction w ON w.id=s.world_id
LEFT JOIN npc_task t ON t.world_id=s.world_id AND t.actor_id=s.actor_id AND t.id=s.task::uuid;
"""
GRAPH = """
MATCH (a:WorldNode {worldId:$world,id:$actor}), (p:WorldNode {worldId:$world,id:$place})
RETURN p.data AS placeData, EXISTS { MATCH (a)-[u:has {role:'use'}]->(p) WHERE u.validTo IS NULL } AS registered,
EXISTS { MATCH (a)-[h:status {role:'content'}]->()-[v:status {role:'about'}]->(p)
 WHERE h.validTo IS NULL AND v.validTo IS NULL AND h.data CONTAINS '"text":"home"' } AS home
"""
GRAPH_CLIENT = """
const neo=require('neo4j-driver'),fs=require('node:fs'),e=process.env;
const input=JSON.parse(fs.readFileSync(0,'utf8'));
const driver=neo.driver(e.NEO4J_URI,neo.auth.basic(e.NEO4J_USER||'neo4j',e.NEO4J_PASSWORD));
const session=driver.session({defaultAccessMode:neo.session.READ});
(async()=>{try{const result=await session.executeRead(tx=>tx.run(input.query,input.params));
console.log(JSON.stringify(result.records[0]?.toObject()??null));}finally{await session.close();await driver.close();}})().catch(()=>{process.exitCode=1});
"""


def run(args, data=None):
    return subprocess.run(
        args, input=data, text=True, capture_output=True, check=True, timeout=8
    ).stdout.strip()


def api_container():
    slot = run(
        [
            "docker",
            "exec",
            "gestaloka-local2-caddy-1",
            "wget",
            "-qO-",
            "-T",
            "2",
            "http://127.0.0.1:3000/",
        ]
    )
    if slot not in ("api", "api-next"):
        raise ValueError("現在のAPIを確認できない")
    return "gestaloka-local2-" + slot + "-1"


def graph_read(query, **params):
    return json.loads(
        run(
            [
                "docker",
                "exec",
                "-i",
                "-w",
                "/app/packages/server",
                api_container(),
                "node",
                "-e",
                GRAPH_CLIENT,
            ],
            json.dumps({"query": query, "params": params}),
        )
    )


def search_tokens(text):
    words = re.findall(r"[^\W_]+", text)
    grams = list(
        dict.fromkeys(word[i : i + 3] for word in words for i in range(len(word) - 2))
    )
    # Sample the entire utterance, including questions after the greeting.
    if len(grams) > 80:
        grams = [grams[i * (len(grams) - 1) // 79] for i in range(80)]
    return " OR ".join('"' + word + '"' for word in grams)


def decision_sources(label, term, statements):
    root = ROOT / "openclaw"
    archive = root / "control/handover.sqlite"
    catalog = root / "control/precedent-sections.sqlite"
    guide = root / "ops/precedent-topics.json"
    if not archive.is_file():
        return {"status": "not_searched", "candidates": []}
    topics = json.loads(guide.read_text()) if guide.is_file() else []
    inputs = [term or "", *statements, label]
    codes = dict.fromkeys(
        code
        for topic in topics
        if any(alias in text for alias in topic["terms"] for text in inputs)
        for code in topic["decisions"]
    )
    db = sqlite3.connect(archive.resolve().as_uri() + "?mode=ro", uri=True)
    try:
        hits = {}
        for query in dict.fromkeys(filter(None, map(search_tokens, inputs))):
            for row, file, part, body in db.execute(
                "SELECT rowid,file,part,substr(text,1,1300) FROM archive WHERE archive MATCH ? AND agent='main' "
                "AND file IN ('owner-decisions.md','owner-decisions-delta.md','standing-instructions-and-memory.md','standing-instructions-and-decisions-delta.md') "
                "ORDER BY bm25(archive),rowid LIMIT 3",
                (query,),
            ):
                hits[row] = {"rowId": row, "file": file, "part": part, "excerpt": body}
        if not catalog.is_file():
            if codes:
                raise ValueError("先例の節索引を作成してください")
            # During upgrade keep the former contiguous-section lookup available.
            if hits:
                top = next(iter(hits.values()))
                header = re.search(r"Q-[0-9]+", top["excerpt"].split("\n", 1)[0])
                if header:
                    for offset in range(1, 4):
                        ref = top["rowId"] + offset
                        row = db.execute(
                            "SELECT file,part,substr(text,1,1300) FROM archive WHERE rowid=? AND agent='main' AND file=? AND part=?",
                            (ref, top["file"], top["part"] + offset),
                        ).fetchone()
                        if not row or (
                            row[2].lstrip().startswith("## ")
                            and not re.search(
                                r"\b" + header[0] + r"(?![0-9])",
                                row[2].lstrip().split("\n", 1)[0],
                            )
                        ):
                            break
                        hits[ref] = {
                            "rowId": ref,
                            "file": row[0],
                            "part": row[1],
                            "excerpt": row[2],
                        }
            return {
                "status": "section_index_missing",
                "candidates": list(hits.values()),
            }
        db.execute(
            "ATTACH DATABASE ? AS sections", (catalog.resolve().as_uri() + "?mode=ro",)
        )
        if json.loads(
            db.execute("SELECT stamp FROM sections.snapshot").fetchone()[0]
        ) != stamp(archive.resolve()):
            raise ValueError("原記録の更新後に節索引が再作成されていません")
        matched_codes = dict.fromkeys(codes)
        for ref in hits:
            matched_codes.update(
                dict.fromkeys(
                    c
                    for (c,) in db.execute(
                        "SELECT DISTINCT code FROM sections.piece WHERE ref=?", (ref,)
                    )
                )
            )
        evidence = {}
        missing = []
        for code in matched_codes:
            found = False
            for file, part, ref, start, stop, digest, heading in db.execute(
                "SELECT file,part,ref,start,stop,digest,heading FROM sections.piece WHERE code=? ORDER BY file LIKE '%-delta.md',file,part,start",
                (code,),
            ):
                found = True
                key = (ref, start, stop)
                if key in evidence:
                    evidence[key]["decisionIds"].append(code)
                    continue
                record = db.execute(
                    "SELECT text FROM archive WHERE rowid=? AND agent='main' AND file=? AND part=?",
                    (ref, file, part),
                ).fetchone()
                if (
                    not record
                    or hashlib.sha256(record[0].encode()).hexdigest() != digest
                ):
                    raise ValueError(
                        "引き継ぎ原本と節索引が不一致です。索引を再作成してください"
                    )
                # Keep actual operative text and amendments, including late clauses in a long part.
                evidence[key] = {
                    "rowId": ref,
                    "file": file,
                    "part": part,
                    "decisionIds": [code],
                    "heading": heading,
                    "excerpt": record[0][start:stop].strip(),
                }
            if not found:
                missing.append(code)
        covered = {e["rowId"] for e in evidence.values()}
        return {
            "status": "candidate_search",
            "topicDecisionIds": list(codes),
            "missingDecisionIds": missing,
            "candidates": [
                *evidence.values(),
                *(v for ref, v in hits.items() if ref not in covered),
            ],
        }
    finally:
        db.close()


REPORT_QUERY = """
WITH report AS (
 SELECT * FROM player_report WHERE world_id=:'world'::uuid AND id=:'report'::uuid
), visible AS (
 SELECT DISTINCT b.chat_id
 FROM report r JOIN bot_record b ON b.actor_id=r.actor_id
 JOIN bot_scene s ON s.id=b.scene_id AND s.world_id=r.world_id
 WHERE b.chat_id < :'before'::bigint AND (:'record'='' OR b.chat_id=nullif(:'record','')::bigint)
 ORDER BY b.chat_id DESC LIMIT (:'scan'::int + 1)
), history AS (
 SELECT c.id,c.recorded_at,c.session_id,c.payload
 FROM (SELECT chat_id FROM visible ORDER BY chat_id DESC LIMIT :'scan'::int) v
 JOIN bot_chat c ON c.id=v.chat_id CROSS JOIN report r
 WHERE c.recorded_at >= :'since'::timestamptz AND c.recorded_at < :'until'::timestamptz
 AND ((:'terms'='[]' AND :'commit'='') OR EXISTS (
   SELECT FROM jsonb_array_elements(c.payload->'entries') e
   WHERE (:'commit'='' OR (e->>'actorId'=r.actor_id::text AND e#>>'{result,commitId}'=:'commit'))
   AND (:'terms'='[]' OR EXISTS (
     SELECT FROM jsonb_array_elements_text(:'terms'::jsonb) term
     WHERE strpos(concat_ws(E'\\n',e->>'input',e#>>'{result,observation}',e#>>'{result,stateChanges}',e#>>'{result,items}'),term)>0
   ))))
 ORDER BY c.id DESC LIMIT 11
), task AS (
 SELECT t.* FROM report r JOIN npc_task t ON t.world_id=r.world_id AND t.counterpart_id=r.actor_id
 WHERE t.id=nullif(:'task','')::uuid
)
SELECT jsonb_build_object('worldId',r.world_id,'reportId',r.id,'actorId',r.actor_id,
 'graph',(SELECT world_id FROM world_construction WHERE id=r.world_id),
 'createdAt',r.created_at,'report',r.text,'issueNumber',r.issue_number,'decisionId',r.decision_id,
 'nextBefore',CASE WHEN (SELECT count(*) FROM history)>10 THEN (SELECT id::text FROM history ORDER BY id DESC OFFSET 9 LIMIT 1)
 WHEN (SELECT count(*) FROM visible)>:'scan'::int THEN (SELECT chat_id::text FROM visible ORDER BY chat_id DESC OFFSET (:'scan'::int-1) LIMIT 1) END,
 'records',(SELECT jsonb_agg(jsonb_build_object('recordId',h.id::text,'at',h.recorded_at,'sessionId',h.session_id,
    'entries',(SELECT jsonb_agg(jsonb_build_object('number',n,'actorId',entry->>'actorId',
       'input',CASE WHEN :'record'='' AND :'commit'='' THEN left(entry->>'input',130) ELSE entry->>'input' END,
       'command',req.command,'commitId',entry#>>'{result,commitId}','state',entry#>>'{result,state}',
       'success',entry#>'{result,outcome,success}','observation',entry->'result' ? 'observation',
       'stateChanges',entry->'result' ? 'stateChanges','items',entry->'result' ? 'items') ORDER BY n)
      FROM jsonb_array_elements(h.payload->'entries') WITH ORDINALITY v(entry,n)
      LEFT JOIN bot_request req ON req.world_id=r.world_id AND req.actor_id::text=entry->>'actorId'
        AND req.id=nullif(entry#>>'{result,commitId}','')::uuid)) ORDER BY h.id DESC)
   FROM (SELECT * FROM history ORDER BY id DESC LIMIT 10) h),
 'task',(SELECT jsonb_build_object('taskId',t.id,'npcId',t.actor_id,'purpose',t.purpose,'state',t.state,'wait',t.wait,
    'steps',(SELECT jsonb_agg(jsonb_build_object('at',x.at,'requestId',x.id,'command',x.outcome->>'command',
     'succeeded',x.outcome->'succeeded','stateAtStep',x.outcome->>'state','currentReceipt',a.result->>'state',
     'observation',x.result ? 'observation','note',left(x.outcome->>'note',220)) ORDER BY x.at DESC,x.id DESC)
     FROM (SELECT * FROM npc_task_step WHERE task_id=t.id AND world_id=t.world_id AND actor_id=t.actor_id
           ORDER BY at DESC,id DESC LIMIT 10) x LEFT JOIN play_application a ON a.id=x.id AND a.world_id=t.world_id AND a.sender=t.actor_id))
    FROM task t))
FROM report r
"""


def read_records(query, *, database=None, **variables):
    return run(
        [
            "docker",
            "exec",
            "-i",
            "-e",
            "PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=4000",
            "gestaloka-local2-identity-postgres-1"
            if database
            else "gestaloka-local2-postgres-1",
            "sh",
            "-c",
            'db=${1:-$POSTGRES_DB}; shift; exec psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$db" "$@"',
            "psql",
            database or "",
            *[arg for k, v in variables.items() for arg in ("-v", k + "=" + v)],
        ],
        query,
    )


ACCOUNT = """
SELECT json_build_object('worldId',p.world_id,'reportId',p.id,'actorId',p.actor_id,
  'createdAt',p.created_at,'checkedAt',now(),'userKey',p.user_id,'identityKey',i.ory_id,
  'account',json_build_object(
    'identityLinked',i.id IS NOT NULL,'registered',u.id IS NOT NULL,'banned',u.banned,
    'currentConsent',CASE WHEN :'edition'<>'' THEN EXISTS (
      SELECT FROM app_legal_consent WHERE user_id=p.user_id AND version=:'edition') END,
    'player',(
      SELECT json_build_object('linked',count(*)>0,'active',coalesce(bool_or(s.active),false),
        'slotReleased',bool_or(a.player_slot_released))
      FROM world_subject s JOIN world_access a ON a.subject_id=s.id
      WHERE s.user_id=p.user_id AND a.construction_id=p.world_id
        AND a.actor_id=p.actor_id AND a.role='player'),
    'playPermissions',(
      SELECT json_build_object('notRevoked',count(*) FILTER (WHERE NOT d.revoked),
        'revoked',count(*) FILTER (WHERE d.revoked))
      FROM player_device d LEFT JOIN world_join j ON j.id=d.id AND j.subject_id=d.user_id
      WHERE d.user_id=p.user_id AND d.world_id=p.world_id
        AND coalesce(d.actor_id,j.actor_id)=p.actor_id)))
FROM player_report p LEFT JOIN app_identity i ON i.id=p.user_id
LEFT JOIN app_user u ON u.id=p.user_id
WHERE p.world_id=:'world'::uuid AND p.id=:'report'::uuid
"""

AUTHENTICATION = """
SELECT json_build_object('state',i.state,
  'retainedSessions',count(s.authenticated_at),
  'lastAuthenticatedAt',max(s.authenticated_at) AT TIME ZONE 'UTC',
  'hasActiveSession',count(*) FILTER (WHERE s.active AND s.expires_at>(now() AT TIME ZONE 'UTC'))>0)
FROM identities i LEFT JOIN sessions s ON s.identity_id=i.id
WHERE i.id=:'identity'::uuid GROUP BY i.id,i.state
"""

WITHDRAWAL = """
SELECT json_build_object('confirmedAt',confirmed_at,'structuredAt',structured_at,
  'reviewedAt',reviewed_at,'erasedAt',erased_at,'finishedAt',finished_at)
FROM withdrawal_receipt WHERE user_id=:'member'::uuid AND identity_id=:'identity'::uuid
"""


def account_evidence(world, report):
    # Resolve account keys only from the scoped report. Never return them to the agent.
    edition = run(
        [
            "docker",
            "exec",
            "-w",
            "/app/packages/server",
            api_container(),
            "node",
            "-e",
            "import('./dist/http/legal.js').then(m=>console.log(m.legalConfigured?m.legalVersion:''))",
        ]
    )
    raw = read_records(ACCOUNT, world=world, report=report, edition=edition)
    if not raw:
        raise ValueError("対象世界の報告を確認できません")
    result = json.loads(raw)
    member, identity = result.pop("userKey"), result.pop("identityKey")
    if identity:
        result["account"]["authentication"] = json.loads(
            read_records(AUTHENTICATION, database="kratos", identity=identity) or "null"
        )
        result["account"]["withdrawal"] = json.loads(
            read_records(WITHDRAWAL, database="ory", member=member, identity=identity)
            or "null"
        )
    result["limits"] = (
        "報告者の登録・人物の紐付けと、同じ人物のAIプレイ許可、本人のWeb認証は別。"
        "解除済み件数は残存行のみ。解除日時・個々の拒否原因・本人別ログイン失敗履歴は確認不能。"
        "認証日時は残るセッションの最終認証。現在のログイン可否や操作した人の本人性は断定しない。"
        "withdrawalは正式な退会受付。nullは一致する受付なし。削除で報告が消えた後は追跡不可。"
    )
    return result


RECEIPTS = """
UNWIND $ids AS id
MATCH (r:WorldReceipt {worldId:$world,commitId:id})
RETURN collect(r.data) AS receipts
"""


def add_receipts(result, graph, commit):
    # Only follow commits found in the reporter's own visible actions.
    entries = [
        e
        for row in result["records"] or []
        for e in row["entries"] or []
        if e["actorId"] == result["actorId"]
        and e["commitId"]
        and (not commit or commit == e["commitId"])
    ]
    if not entries:
        return
    data = graph_read(RECEIPTS, world=graph, ids=list({e["commitId"] for e in entries}))
    receipts = {r["commitId"]: r for r in map(json.loads, data["receipts"])}
    for entry in entries:
        receipt = receipts.get(entry["commitId"])
        if not receipt:
            entry["confirmed"] = None
            continue
        changes = receipt["changes"]
        if not commit:
            changes = {
                "nodes": [
                    {k: n[k] for k in ("id", "kind", "text", "count") if k in n}
                    for n in changes["nodes"]
                ],
                "revisions": [
                    {k: n[k] for k in ("id", "text", "count") if k in n}
                    for n in changes["revisions"]
                    if "count" in n
                ],
                "ended": len(changes["endEdges"]),
            }
        entry["confirmed"] = {"at": receipt["at"], "changes": changes}


def boundary(value, default):
    if value is None:
        return default
    at = datetime.datetime.fromisoformat(value)
    if at.tzinfo is None:
        raise ValueError("日時には時差を指定してください")
    return at.isoformat()


def request_errors(lines, requests):
    # Only the structured result carries the request ID. An adjacent stack is
    # supporting evidence, never return raw exceptions, messages or LLM output.
    for i, line in enumerate(lines):
        stamp, _, body = line.partition(" ")
        if not body.startswith("{") or '"judgment-material-result"' not in body:
            continue
        event = json.loads(body)
        row = requests.get(event.get("requestId"))
        if (
            row
            and event.get("event") == "judgment-material-result"
            and event.get("outcome") == "error"
        ):
            error = {
                "at": stamp,
                "requestId": event["requestId"],
                "command": row["command"],
                "receivedAt": row["receivedAt"],
            }
            if i + 1 < len(lines):
                at, _, body = lines[i + 1].partition(" ")
                if (
                    re.fullmatch(
                        r"POST /api/worlds/:id/session [A-Za-z]+Error:.*", body
                    )
                    and 0
                    <= (
                        datetime.datetime.fromisoformat(at)
                        - datetime.datetime.fromisoformat(stamp)
                    ).total_seconds()
                    <= 0.05
                ):
                    error["adjacentException"] = body.split()[2].rstrip(":")
                    for frame in lines[i + 2 : i + 23]:
                        text = frame.partition(" ")[2].strip()
                        if text.startswith(("raw:", "POST ", "GET ", '{"event"')):
                            break
                        if (
                            re.fullmatch(r'"[a-zA-Z_][a-zA-Z0-9_]{0,60}"', text)
                            and error.get("validation") == "unrecognized_keys"
                        ):
                            error.setdefault("unknownFields", []).append(
                                text.strip('"')
                            )
                        if re.fullmatch(r'"code": "[a-z_]+",?', text):
                            error["validation"] = text.split('"')[3]
                        if re.fullmatch(
                            r"at (?:async )?[#\w.]+ \(file:///app/(?:packages/server|apps/api)/dist/[\w./-]+:\d+:\d+\)",
                            text,
                        ):
                            error.setdefault("frames", []).append(
                                text.split(" (")[0].removeprefix("at ")
                            )
                            if len(error["frames"]) == 3:
                                break
            yield error


def report_logs(p, world, report):
    raw = read_records(
        """
        SELECT json_build_object('worldId',world_id,'reportId',id,'actorId',actor_id,'createdAt',created_at)
        FROM player_report WHERE world_id=:'world'::uuid AND id=:'report'::uuid AND actor_id IS NOT NULL
    """,
        world=world,
        report=report,
    )
    if not raw:
        raise ValueError("対象世界の報告者を確認できません")
    result = json.loads(raw)
    end = datetime.datetime.fromisoformat(boundary(p.get("until"), result["createdAt"]))
    start = datetime.datetime.fromisoformat(
        boundary(p.get("since"), (end - datetime.timedelta(hours=1)).isoformat())
    )
    if start >= end:
        raise ValueError("開始日時を終了日時より前にしてください")
    if end - start > datetime.timedelta(hours=1):
        start = end - datetime.timedelta(hours=1)
        result["nextUntil"] = start.isoformat()
    result.update(
        since=start.isoformat(), until=end.isoformat(), errors=[], unavailable=[]
    )
    requests = json.loads(
        read_records(
            """
        SELECT coalesce(json_object_agg(b.id,json_build_object('command',b.command,'receivedAt',b.received_at)), '{}')
        FROM player_report p JOIN bot_request b ON b.world_id=p.world_id
          AND b.user_id=p.user_id AND b.actor_id=p.actor_id
        WHERE p.id=:'report'::uuid AND p.world_id=:'world'::uuid
          AND b.received_at>=:'start'::timestamptz AND b.received_at<:'end'::timestamptz
          AND (:'rid'='' OR b.id=nullif(:'rid','')::uuid)
    """,
            report=report,
            world=world,
            start=result["since"],
            end=result["until"],
            rid=str(UUID(p["requestId"])) if p.get("requestId") else "",
        )
    )
    result["requestCount"] = len(requests)
    for slot in ("api", "api-next") if requests else ():
        proc = subprocess.run(
            [
                "docker",
                "logs",
                "--timestamps",
                "--since",
                result["since"],
                "--until",
                result["until"],
                "gestaloka-local2-" + slot + "-1",
            ],
            check=False,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            errors="replace",
            timeout=7,
        )
        if proc.returncode or not proc.stdout:
            result["unavailable"].append(slot)
            continue
        result["errors"].extend(request_errors(proc.stdout.splitlines(), requests))
    result["limits"] = (
        "報告者の期間内の要求IDに一致した判定エラーのみ。例外とフレームは直後の参考情報。未記録やログ入替あり。空でも成功とは限らない。nextUntilがあればuntilに指定して続行。"
    )
    return result


def report_evidence(p, cfg):
    world = str(UUID(p["worldId"]))
    if world not in cfg["worldIds"]:
        raise ValueError("対象外の世界")
    report = str(UUID(p["reportId"]))
    if p.get("account") is True:
        return account_evidence(world, report)
    if p.get("logs") is True:
        return report_logs(p, world, report)
    before = str(p.get("before", "9223372036854775807"))
    record = str(p.get("recordId", ""))
    if not before.isdecimal() or (record and not record.isdecimal()):
        raise ValueError("記録番号が不正です")
    terms = p.get("terms", [])
    if not isinstance(terms, list) or any(
        not isinstance(t, str) or not t.strip() for t in terms
    ):
        raise ValueError("検索語は空でない文字列の配列で指定してください")
    commit = str(UUID(p["commitId"])) if p.get("commitId") else ""
    search = terms or commit or p.get("since") or p.get("until")
    raw = read_records(
        REPORT_QUERY,
        world=world,
        report=report,
        before=before,
        record=record,
        scan="500" if search else "11",
        terms=json.dumps(terms, ensure_ascii=False),
        since=boundary(p.get("since"), "-infinity"),
        until=boundary(p.get("until"), "infinity"),
        commit=commit,
        task=str(UUID(p["taskId"])) if p.get("taskId") else "",
    )
    if not raw:
        raise ValueError("対象世界の報告を確認できません")
    result = json.loads(raw)
    graph = result.pop("graph")
    if p.get("taskId") and not result["task"]:
        raise ValueError("この世界・報告者に対応する用件を確認できません")
    if (record or commit) and not result["records"] and not result["nextBefore"]:
        raise ValueError("報告者の記録を確認できません")
    if search or record:
        add_receipts(result, graph, commit)
    result["limits"] = (
        "termsは入力・観察・状態変更等の部分一致。検索は直近から500記録ずつ、該当10件まで。"
        "0件でもnextBeforeがあれば同条件のbeforeで続行。検索・recordIdのconfirmedは本人の確定変更の抜粋、"
        "commitIdで全変更。本人の経験と相手の受付・支払は別。用件は直近10手順。"
    )
    return result


def check(p):
    cfg = json.loads((ROOT / "monitor/openclaw.json").read_text())
    if p.get("operation") == "runtime.logs":
        return runtime_logs(p, cfg["worldIds"])
    if "reportId" in p:
        return report_evidence(p, cfg)
    world, actor, case = (
        str(UUID(str(p[k]))) for k in ("worldId", "actorId", "caseId")
    )
    if world != cfg["worldId"] or actor not in cfg["actors"].values():
        raise ValueError("対象外の世界・担当人物")
    memo, place, proposed, receipt = (
        str(UUID(str(p[k]))) if p.get(k) else ""
        for k in ("memoId", "placeId", "proposedRecipientId", "receiptId")
    )
    raw = read_records(
        QUERY,
        world=world,
        actor=actor,
        case=case,
        memo=memo,
        receipt=receipt,
        place=place,
    )
    if not raw:
        raise ValueError("本人の現行案件が見つからない")
    out = json.loads(raw)
    if p.get("version") is not None and p["version"] != out["version"]:
        raise ValueError("案件の版が変わったため読み直しが必要")
    graph = out.pop("graph")
    speakers = {s["speakerId"] for s in out["statements"] or []}
    person = out["counterpartId"]
    confirmed = bool(person and speakers == {person})
    submission = out["originalSubmission"]
    conflicting_submission = bool(submission and submission["sender"] != person)
    confirmed = confirmed and not conflicting_submission
    out["identity"] = (
        "matched"
        if confirmed
        else "conflicting"
        if conflicting_submission or (person and speakers and person not in speakers)
        else "unverified"
    )

    def compare(recipients):
        if not confirmed:
            return "unverified"
        return "matched" if recipients == [person] else "mismatch"

    if out["memo"]:
        out["memo"]["addresseeCheck"] = compare(out["memo"]["recipients"])
    if out["notice"]:
        out["notice"]["addresseeCheck"] = compare([out["notice"]["actorId"]])
    if proposed:
        out["proposedRecipientCheck"] = compare([proposed])
    transfers = out["transfers"] or []
    out["moreTransfers"] = len(transfers) > 20
    out["transfers"] = transfers[:20]
    for t in out["transfers"]:
        # Receipt is tied to the exact request, amount reservation, sender and recipient.
        consistent = t["recipient"] == person and t["quantity"] == t["recordedQuantity"]
        if consistent and t["ledgerAccepted"] and t["outcomes"] == ["accepted"]:
            t["status"] = "settled"
        elif consistent and not t["ledgerAccepted"] and t["pending"]:
            t["status"] = "pending"
        else:
            t["status"] = "needs_review"
    if place:
        out["place"] = {"id": place, "status": "unverified"}
        if confirmed:
            v = graph_read(GRAPH, world=graph, actor=person, place=place)
            if v is not None:
                out["place"].update(
                    name=json.loads(v.pop("placeData"))["text"], **v, status="verified"
                )
    out["rule"] = {"status": "individual_case_only"}
    term = p.get("ruleTerm")
    if term:
        if (
            not isinstance(term, str)
            or not 1 <= len(term.strip()) <= 80
            or "\n" in term
        ):
            raise ValueError("規程の照合語が不正")
        policy = (ROOT / "openclaw/ops/standing-policy.md").read_text()
        lines = [line[:500] for line in policy.splitlines() if term in line]
        out["rule"] = {
            "term": term,
            "source": "standing-policy.md",
            "matchingLines": lines[:4],
            "status": "review_scope"
            if lines
            else "no_general_authority_in_checked_policy",
        }
    statements = out["statements"] or []
    out["archivedPrecedents"] = decision_sources(
        out["label"], term, [s["excerpt"] for s in statements] if confirmed else []
    )
    for statement in statements:
        statement["excerpt"] = statement["excerpt"][:450]
    out["checkedAt"] = datetime.datetime.now(datetime.UTC).isoformat()
    return out


if __name__ == "__main__":
    try:
        raw = sys.stdin.buffer.readline(4097)
        if len(raw) > 4096:
            raise ValueError("照合要求が大きすぎます")
        print(json.dumps(check(json.loads(raw)), ensure_ascii=False))
    except (
        ValueError,
        KeyError,
        TypeError,
        OSError,
        subprocess.SubprocessError,
    ) as exc:
        print(
            json.dumps(
                {
                    "error": str(exc)
                    if isinstance(exc, ValueError) and type(exc) is ValueError
                    else "照合不能。入力またはデータ接続を確認してください"
                },
                ensure_ascii=False,
            )
        )
