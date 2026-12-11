"""Read one scoped operations case. JSON on stdin/stdout (CLI or private systemd socket)."""

import datetime
import json
import re
import sqlite3
import subprocess
import sys
from pathlib import Path
from uuid import UUID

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
 'chatId',s.chat,'statements',(SELECT jsonb_agg(jsonb_build_object('speakerId',e->>'actorId','excerpt',left(e->>'input',450)))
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


def decision_sources(label, term):
    # Trigram MATCH uses the archive index; an empty result cannot disprove a rule.
    words = re.findall(r"[^\W_]+", (term or "") + " " + label[:100])
    tokens = list(
        dict.fromkeys(word[i : i + 3] for word in words for i in range(len(word) - 2))
    )[:80]
    path = ROOT / "openclaw/control/handover.sqlite"
    if not tokens or not path.is_file():
        return {"status": "not_searched", "candidates": []}
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    try:
        hits = db.execute(
            "SELECT rowid,file,part,substr(text,1,1300) FROM archive WHERE archive MATCH ? AND agent='main' "
            "AND file IN ('owner-decisions.md','owner-decisions-delta.md','standing-instructions-and-memory.md') "
            "ORDER BY bm25(archive),rowid LIMIT 3",
            (" OR ".join('"' + t + '"' for t in tokens),),
        ).fetchall()
        if hits:
            row, source, part, first = hits[0]
            section = re.search(r"Q-[0-9]+", first.split("\n", 1)[0])
            if section:
                # A decision and its amendments can span several indexed parts.
                # Return the next parts as source excerpts, never as standalone rules.
                following = db.execute(
                    "SELECT rowid,file,part,substr(text,1,1300) FROM archive "
                    "WHERE rowid BETWEEN ? AND ? AND agent='main' AND file=? ORDER BY rowid",
                    (row + 1, row + 3, source),
                )
                continuation = []
                for rid, name, number, excerpt in following:
                    if number != part + len(continuation) + 1:
                        break
                    title = excerpt.lstrip().split("\n", 1)[0]
                    if title.startswith("## ") and not re.search(
                        r"\b" + section[0] + r"(?![0-9])", title
                    ):
                        break
                    continuation.append((rid, name, number, excerpt))
                hits = list(dict.fromkeys([hits[0], *continuation, *hits[1:]]))
        return {
            "status": "candidate_search",
            "candidates": [
                {"rowId": row, "file": f, "part": part, "excerpt": body}
                for row, f, part, body in hits
            ],
        }
    finally:
        db.close()


def check(p):
    cfg = json.loads((ROOT / "monitor/openclaw.json").read_text())
    world, actor, case = (
        str(UUID(str(p[k]))) for k in ("worldId", "actorId", "caseId")
    )
    if world != cfg["worldId"] or actor not in cfg["actors"].values():
        raise ValueError("対象外の世界・担当人物")
    memo, place, proposed, receipt = (
        str(UUID(str(p[k]))) if p.get(k) else ""
        for k in ("memoId", "placeId", "proposedRecipientId", "receiptId")
    )
    raw = run(
        [
            "docker",
            "exec",
            "-i",
            "-e",
            "PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=4000",
            "gestaloka-local2-postgres-1",
            "sh",
            "-c",
            'exec psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"',
            "psql",
            "-v",
            "world=" + world,
            "-v",
            "actor=" + actor,
            "-v",
            "case=" + case,
            "-v",
            "memo=" + memo,
            "-v",
            "receipt=" + receipt,
            "-v",
            "place=" + place,
        ],
        QUERY,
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
            v = json.loads(
                run(
                    [
                        "docker",
                        "exec",
                        "-i",
                        "-w",
                        "/app/packages/server",
                        "gestaloka-local2-" + slot + "-1",
                        "node",
                        "-e",
                        GRAPH_CLIENT,
                    ],
                    json.dumps(
                        {
                            "query": GRAPH,
                            "params": {"world": graph, "actor": person, "place": place},
                        }
                    ),
                )
            )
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
    out["archivedPrecedents"] = decision_sources(out["label"], term)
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
