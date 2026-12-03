import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
const db = new PGlite();
const owner = "70000000-0000-0000-0000-000000000001",
  rep = "70000000-0000-0000-0000-000000000002",
  outsider = "70000000-0000-0000-0000-000000000003";
let org: string, otherOrg: string;
async function user(id: string) {
  await db.exec(
    `reset role; insert into auth.sessions(id,user_id) values('${id}','${id}') on conflict do nothing; insert into private.security_sessions(session_id,user_id) values('${id}','${id}') on conflict do nothing; select set_config('request.jwt.claims','{"session_id":"${id}"}',false)`,
  );
  await db.exec(
    `reset role; set role authenticated; select set_config('request.jwt.claim.sub','${id}',false)`,
  );
}
const rows = async (sql: string, params: any[] = []) =>
  (await db.query<any>(sql, params)).rows;
const one = async (sql: string, params: any[] = []) =>
  (await rows(sql, params))[0]?.v;
async function asOwner(sql: string, params: any[] = []) {
  await db.exec("reset role");
  return rows(sql, params);
}
async function lead(name: string, as = owner, o = org) {
  await user(as);
  return one(
    "insert into public.leads(org_id,owner_id,source,name,company_name) values($1,$2,'Referral',$3,'Globex') returning id v",
    [o, as, name],
  );
}
// A lead with one of everything that can point at it.
async function linkedLead(name: string, as = owner) {
  const id = await lead(name, as);
  await user(as);
  const deal = await one(
    "insert into public.deals(org_id,owner_id,name,lead_id,amount) values($1,$2,$3,$4,500) returning id v",
    [org, as, name + " deal", id],
  );
  const pitch = await one(
    "insert into public.pitches(org_id,owner_id,name,lead_id,deal_id) values($1,$2,$3,$4,$5) returning id v",
    [org, as, name + " proposal", id, deal],
  );
  const task = await one(
    "insert into public.tasks(org_id,owner_id,name,due_date,lead_id) values($1,$2,$3,current_date,$4) returning id v",
    [org, as, name + " task", id],
  );
  const activity = await one(
    "insert into public.activities(org_id,owner_id,name,lead_id) values($1,$2,$3,$4) returning id v",
    [org, as, name + " call", id],
  );
  return { id, deal, pitch, task, activity };
}
const deleteLead = async (id: string, as = owner, o = org) => {
  await user(as);
  return rows(
    "delete from public.leads where id=$1 and org_id=$2 returning id",
    [id, o],
  );
};
beforeAll(async () => {
  await db.exec(
    `create role service_role nologin bypassrls;create role supabase_auth_admin nologin;create role anon nologin;create role authenticated nologin;create schema auth;create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz,user_agent text,ip inet);create table auth.users(id uuid primary key,email text);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;insert into auth.users values('${owner}','owner@test.invalid'),('${rep}','rep@test.invalid'),('${outsider}','out@test.invalid');`,
  );
  for (const m of readdirSync("database/supabase/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    await db.exec(readFileSync(`database/supabase/migrations/${m}`, "utf8"));
  await user(owner);
  org = await one(
    "select public.create_workspace('TEST ONLY Delete lead','Owner') v",
  );
  await rows(
    "select public.manage_member($1,'rep@test.invalid','Sales Representative')",
    [org],
  );
  await user(outsider);
  otherOrg = await one(
    "select public.create_workspace('TEST ONLY Elsewhere','Out') v",
  );
}, 30000);
afterAll(async () => await db.close());

describe("delete a lead that other records point to", () => {
  it("deletes the lead and keeps its deal, proposal, task and activity with the link cleared", async () => {
    const r = await linkedLead("Asha");
    expect(await deleteLead(r.id)).toHaveLength(1);
    expect(
      await asOwner("select id from public.leads where id=$1", [r.id]),
    ).toHaveLength(0);
    const kept = await asOwner(
      `select 'deal' t,lead_id,amount::text from public.deals where id=$1
       union all select 'pitch',lead_id,deal_id::text from public.pitches where id=$2
       union all select 'task',lead_id,null from public.tasks where id=$3
       union all select 'activity',lead_id,null from public.activities where id=$4 order by 1`,
      [r.deal, r.pitch, r.task, r.activity],
    );
    expect(kept).toEqual([
      { t: "activity", lead_id: null, amount: null },
      { t: "deal", lead_id: null, amount: "500.00" },
      { t: "pitch", lead_id: null, amount: r.deal },
      { t: "task", lead_id: null, amount: null },
    ]);
  });
  it("deletes a converted lead and keeps the contact and deal it created", async () => {
    const id = await lead("Ben");
    await user(owner);
    const out = await one("select public.convert_lead_to_contact($1,true) v", [
      id,
    ]);
    expect(await deleteLead(id)).toHaveLength(1);
    expect(
      await asOwner("select lead_id from public.deals where id=$1", [
        out.deal_id,
      ]),
    ).toEqual([{ lead_id: null }]);
    expect(
      await asOwner("select count(*)::int n from public.contacts where id=$1", [
        out.contact_id,
      ]),
    ).toEqual([{ n: 1 }]);
  });
  it("lets a manager delete a lead whose deal belongs to a sales rep", async () => {
    const r = await linkedLead("Chen", rep);
    expect(await deleteLead(r.id, owner)).toHaveLength(1);
    expect(
      await asOwner("select owner_id,lead_id from public.deals where id=$1", [
        r.deal,
      ]),
    ).toEqual([{ owner_id: rep, lead_id: null }]);
  });
  it("still does not let a sales rep or an outsider delete leads", async () => {
    const r = await linkedLead("Dev", rep);
    expect(await deleteLead(r.id, rep)).toHaveLength(0);
    expect(await deleteLead(r.id, outsider, otherOrg)).toHaveLength(0);
    expect(
      await asOwner("select lead_id from public.deals where id=$1", [r.deal]),
    ).toEqual([{ lead_id: r.id }]);
  });
  it("still refuses a deal or proposal pointing at a lead in another workspace", async () => {
    const elsewhere = await lead("Eve", outsider, otherOrg);
    await user(owner);
    await expect(
      rows(
        "insert into public.deals(org_id,owner_id,name,lead_id) values($1,$2,'Cross',$3)",
        [org, owner, elsewhere],
      ),
    ).rejects.toThrow("deals_org_id_lead_id_fkey");
  });
});
