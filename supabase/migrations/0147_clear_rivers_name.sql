-- 0147: River Hub → Clear Rivers (CLEAR-RIVERS-RENAME-PLAN.md).
-- The only user-visible use of the old name in the database is this trigger's error message.
-- Body otherwise identical to 0107's definition (checked against pg_get_functiondef on national).

create or replace function public.profiles_moderator_guard()
 returns trigger
 language plpgsql
 set search_path to 'public', 'extensions'
as $function$
begin
  if (tg_op = 'INSERT' and new.moderator)
     or (tg_op = 'UPDATE' and new.moderator is distinct from old.moderator) then
    if current_user not in ('postgres', 'supabase_admin', 'service_role') and coalesce(auth.role(), '') <> 'service_role' then
      raise exception 'Only Clear Rivers can grant or remove moderator access';
    end if;
  end if;
  return new;
end $function$;
