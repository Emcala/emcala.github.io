-- ═══════════════════════════════════════════════════════════════
-- Análisis Anual — carga por mes
-- Ejecutar UNA vez en Supabase → SQL Editor (proyecto Portal Surcala).
-- No borra ni modifica ventas: agrega una tabla con la fecha y la huella
-- (filas, HL, bultos) de cada mes, y 4 funciones.
-- ═══════════════════════════════════════════════════════════════

-- Fecha de actualización por año y mes: permite subir y descargar solo los meses que cambian
create table if not exists public.analisis_anual_meta_mes (
  yr text not null,
  mes text not null,
  actualizado_en timestamptz not null,
  filas bigint,
  hl numeric,
  bul numeric,
  actualizado_por text,
  primary key (yr, mes)
);
alter table public.analisis_anual_meta_mes enable row level security;

drop policy if exists aamm_select_auth on public.analisis_anual_meta_mes;
create policy aamm_select_auth on public.analisis_anual_meta_mes for select to authenticated using (true);
-- La escritura se hace solo con la función analisis_anual_registrar_meses (verifica auditor)

-- Semilla: los meses ya cargados toman la fecha de su año y su huella (filas, HL, bultos),
-- así la caché que ya tienen los navegadores sigue sirviendo.
insert into public.analisis_anual_meta_mes (yr, mes, actualizado_en, filas, hl, bul, actualizado_por)
select v.yr::text, v.mes, m.actualizado_en, count(*), coalesce(sum(v.hl), 0), coalesce(sum(v.bul), 0), m.actualizado_por
from public.analisis_anual_ventas v
join public.analisis_anual_meta m on m.yr = v.yr::text
group by v.yr, v.mes, m.actualizado_en, m.actualizado_por
on conflict (yr, mes) do nothing;

-- Borra hasta p_limite filas de un mes (devuelve cuántas borró; se repite hasta 0)
create or replace function public.analisis_anual_borrar_mes(p_yr smallint, p_mes text, p_limite integer default 50000)
returns integer
language plpgsql
set search_path to 'public', 'pg_temp'
set statement_timeout to '120s'
as $$
declare n integer;
begin
  if not exists (select 1 from public.perfiles p where p.id = auth.uid() and p.rol = 'auditor' and p.activo = true) then
    raise exception 'Solo el usuario auditor puede reemplazar la carga.' using errcode = '42501';
  end if;
  delete from public.analisis_anual_ventas
   where id in (select id from public.analisis_anual_ventas where yr = p_yr and mes = p_mes limit p_limite);
  get diagnostics n = row_count;
  return n;
end $$;

-- Rango de ids de los meses pedidos de un año: [min, max] o null
create or replace function public.analisis_anual_rango_meses(p_yr smallint, p_meses text[])
returns json
language sql stable
set statement_timeout to '30s'
as $$
  select case when count(*) = 0 then null else json_build_array(min(id), max(id)) end
  from public.analisis_anual_ventas
  where yr = p_yr and mes = any(p_meses);
$$;

-- Igual que analisis_anual_leer_compacto, pero solo algunos meses de un año
create or replace function public.analisis_anual_leer_compacto_mes(p_yr smallint, p_meses text[], p_desde bigint, p_hasta bigint)
returns json
language sql stable
set statement_timeout to '30s'
as $$
  select coalesce(json_agg(json_build_array(id, cod_s, cod_s2, un, hl, bul, cli, prod, dias, canal, calibre, marca, yr, mes, fecha) order by id), '[]'::json)
  from public.analisis_anual_ventas
  where yr = p_yr and mes = any(p_meses) and id between p_desde and p_hasta;
$$;

-- Registra la subida: fecha de los meses subidos y del año (con el total real de filas).
-- p_anio_completo = true borra antes las fechas de todos los meses del año.
-- Devuelve la fecha usada, para que el navegador del auditor guarde su caché con el mismo valor.
create or replace function public.analisis_anual_registrar_meses(p_yr text, p_meses text[], p_filas bigint[], p_hl numeric[], p_bul numeric[], p_por text, p_anio_completo boolean default false)
returns json
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
set statement_timeout to '60s'
as $$
declare
  ahora timestamptz := now();
  total bigint;
  i integer;
begin
  if not exists (select 1 from public.perfiles p where p.id = auth.uid() and p.rol = 'auditor' and p.activo = true) then
    raise exception 'Solo el usuario auditor puede registrar la carga.' using errcode = '42501';
  end if;
  if p_anio_completo then
    delete from public.analisis_anual_meta_mes where yr = p_yr;
  end if;
  for i in 1 .. coalesce(array_length(p_meses, 1), 0) loop
    insert into public.analisis_anual_meta_mes (yr, mes, actualizado_en, filas, hl, bul, actualizado_por)
    values (p_yr, p_meses[i], ahora, p_filas[i], p_hl[i], p_bul[i], p_por)
    on conflict (yr, mes) do update
      set actualizado_en = excluded.actualizado_en, filas = excluded.filas, hl = excluded.hl,
          bul = excluded.bul, actualizado_por = excluded.actualizado_por;
  end loop;
  delete from public.analisis_anual_meta_mes mm where mm.yr = p_yr and coalesce(mm.filas, 0) = 0;
  select count(*) into total from public.analisis_anual_ventas where yr = p_yr::smallint;
  insert into public.analisis_anual_meta (yr, actualizado_en, filas, actualizado_por)
  values (p_yr, ahora, total, p_por)
  on conflict (yr) do update
    set actualizado_en = excluded.actualizado_en, filas = excluded.filas, actualizado_por = excluded.actualizado_por;
  return json_build_object('actualizado_en', ahora, 'filas', total);
end $$;

revoke execute on function public.analisis_anual_registrar_meses(text, text[], bigint[], numeric[], numeric[], text, boolean) from anon;
