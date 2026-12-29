-- Rol "preventa": cuenta compartida de los promotores (mapa y formularios).
-- Lee lo que usa el Mapa Surcala y nada más. No cambia nada para los otros roles.
alter table public.perfiles drop constraint if exists perfiles_rol_check;
alter table public.perfiles add constraint perfiles_rol_check
  check (rol = any (array['auditor','supervisor','trade','tecnico','promotor','preventa']));

create or replace function public.es_preventa() returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from perfiles p where p.id = auth.uid() and p.rol = 'preventa')
$$;
revoke all on function public.es_preventa() from public, anon;
grant execute on function public.es_preventa() to authenticated;

-- Restrictivas: se suman a las políticas que ya hay
do $$
declare t text;
begin
  foreach t in array array['maestro_clientes','export_visitas','planificador_skus','planificador_tareas',
    'incentivos_objetivos','supervisores_ventas','vendedores_ventas','cargas_bases'] loop
    execute format('drop policy if exists preventa_no_lee on public.%I', t);
    execute format('create policy preventa_no_lee on public.%I as restrictive for select to authenticated using (not (select public.es_preventa()))', t);
  end loop;
end $$;
