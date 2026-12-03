-- Deleting a lead used to fail with "violates foreign key constraint
-- deals_org_id_lead_id_fkey" whenever a deal or proposal still pointed at it.
-- Now the lead is deleted and those deals and proposals are kept, with their
-- Lead field cleared. Tasks and activities already worked this way.
alter table public.deals
  drop constraint deals_org_id_lead_id_fkey,
  add constraint deals_org_id_lead_id_fkey foreign key (org_id, lead_id)
    references public.leads(org_id, id) on delete set null (lead_id);

alter table public.pitches
  drop constraint pitches_org_id_lead_id_fkey,
  add constraint pitches_org_id_lead_id_fkey foreign key (org_id, lead_id)
    references public.leads(org_id, id) on delete set null (lead_id);
