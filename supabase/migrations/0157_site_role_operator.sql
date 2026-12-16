-- 0157: add the 'operator' site role (the restricted support operator — see SUPPORT-OPERATOR-ROLE-SPEC.md).
-- A new enum value must be committed before any function/cast uses it, so this is its own migration;
-- 0158 adds the helpers and repoints the platform gates.

alter type public.site_role add value if not exists 'operator';
