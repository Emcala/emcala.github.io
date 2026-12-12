-- =====================================================================
-- COBERTURA CVZA · histórico calculado desde Supabase (12-dic-2026)
-- Todo por CÓDIGO DE RUTA (vendedor) y NÚMERO DE CLIENTE, nunca por nombre.
--
-- Fuentes:
--   analisis_anual_ventas  -> clientes con compra por mes, unidad y ruta
--   maestro_clientes       -> cartera reconstruida al mes (Alta fecha / Anulado fecha)
--
-- Dos vistas materializadas chicas (~10 MB) para que la RPC tarde ~0,2 s.
-- Se refrescan con refrescar_cobertura_historico() (~13 s).
-- =====================================================================

-- Fecha del maestro de CHESS en formato m/d/aa (ej. 9/27/18).
-- 12/31/99 = sin fecha (cliente no anulado). /0001 = vacía.
create or replace function public.parse_fecha_mdy(t text) returns date
language sql immutable as $$
  select case when t ~ '^\d{1,2}/\d{1,2}/\d{2}$' and t <> '12/31/99' then
    make_date(
      case when split_part(t,'/',3)::int > 50 then 1900 else 2000 end + split_part(t,'/',3)::int,
      split_part(t,'/',1)::int, split_part(t,'/',2)::int)
  end
$$;

-- Clientes con compra por mes, unidad (C = cerveza, N = NABS) y ruta de la venta.
create materialized view if not exists public.mv_ccc_cliente_mes as
select date_trunc('month', fecha)::date as mes,
       case when un = 'CERVEZAS CMQ' then 'C' else 'N' end as un,
       cod_s2 as ruta,
       cli
from public.analisis_anual_ventas
where un in ('CERVEZAS CMQ','UNG') and hl > 0 and cli is not null and cod_s2 is not null
group by 1,2,3,4;
create index if not exists mv_ccc_cliente_mes_mes_un_idx on public.mv_ccc_cliente_mes (mes, un);
create index if not exists mv_ccc_cliente_mes_cli_idx on public.mv_ccc_cliente_mes (cli);

-- Maestro reducido: ruta actual, alta, baja y licencia de cada cliente (con anulados).
create materialized view if not exists public.mv_maestro_fechas as
select cliente,
       personal_comercial_codigo as ruta,
       parse_fecha_mdy(datos->>'Alta fecha') as alta,
       case when upper(coalesce(btrim(datos->>'Anulado'),'NO')) in ('SI','S','YES','TRUE','1')
            then coalesce(parse_fecha_mdy(datos->>'Anulado fecha'), date '1900-01-01') end as baja,
       upper(coalesce(datos->>'Licencia alcohol','')) = 'SI' as licencia,
       coalesce(lower(datos->>'Fuerza de venta 1 Anulado'),'no') = 'yes' as fv_anulada
from public.maestro_clientes;
create unique index if not exists mv_maestro_fechas_cliente_idx on public.mv_maestro_fechas (cliente);

revoke all on public.mv_ccc_cliente_mes, public.mv_maestro_fechas from anon, authenticated;

create or replace function public.refrescar_cobertura_historico() returns void
language sql security definer set search_path = public as $$
  refresh materialized view public.mv_ccc_cliente_mes;
  refresh materialized view public.mv_maestro_fechas;
$$;
revoke all on function public.refrescar_cobertura_historico() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- cobertura_historico('YYYY-MM') -> jsonb
--   rutas.<codigo>.cartera {c,n}  clientes activos al cierre del mes (hoy si es el mes en curso)
--                                 c = con licencia de alcohol, n = todos
--   rutas.<codigo>.ccc     {c,n}  CCC del mes según la base anual (null si el mes no está cargado)
--   rutas.<codigo>.ma      {c,n}  CCC del mes anterior
--   rutas.<codigo>.mmaa    {c,n}  CCC del mismo mes del año anterior
--   rutas.<codigo>.cnc_ids {c,n}  CNC U3M: en cartera desde antes de la ventana y sin compra
--                                 de la unidad en los 3 meses anteriores (de cualquier ruta)
--   rutas.<codigo>.recup   {c,n}  CNC U3M que compraron en el mes (null si el mes no está en la base;
--                                 el mes en curso se calcula en el navegador con la venta del Planificador)
--   meses_faltantes               meses de la ventana U3M que no están en la base anual
-- La ruta de cartera y CNC es la ruta actual del cliente en el maestro.
-- La ruta del CCC es la de la venta (la que tenía el cliente cuando compró).
-- ---------------------------------------------------------------------
create or replace function public.cobertura_historico(p_mes text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  m          date;
  m_ant      date;
  m_aa       date;
  corte      date;
  v_ini      date;   -- inicio de la ventana U3M
  base_hasta date;
  faltan     text[];
  hay_mes    boolean;
  res        jsonb;
begin
  if p_mes is null or p_mes !~ '^\d{4}-\d{2}$' then raise exception 'Mes inválido: %', p_mes; end if;
  m     := to_date(p_mes || '-01', 'YYYY-MM-DD');
  m_ant := (m - interval '1 month')::date;
  m_aa  := (m - interval '12 months')::date;
  corte := least((m + interval '1 month')::date, current_date + 1);
  v_ini := (m - interval '3 months')::date;

  select max(mes) into base_hasta from mv_ccc_cliente_mes;
  select array_agg(to_char(x, 'YYYY-MM') order by x) into faltan
  from generate_series(v_ini, m_ant, interval '1 month') x
  where not exists (select 1 from mv_ccc_cliente_mes c where c.mes = x::date);
  hay_mes := exists (select 1 from mv_ccc_cliente_mes c where c.mes = m);

  with cart as (
    select cliente, ruta, licencia, alta
    from mv_maestro_fechas
    where coalesce(ruta,'0') <> '0' and not fv_anulada
      and (alta is null or alta < corte)
      and (baja is null or baja >= corte)
  ),
  compras_u3m as (
    select distinct cli, un from mv_ccc_cliente_mes where mes >= v_ini and mes < m
  ),
  compras_mes as (
    select distinct cli, un from mv_ccc_cliente_mes where mes = m
  ),
  cnc as (
    select c.ruta, u.un, c.cliente
    from cart c
    cross join (values ('C'), ('N')) u(un)
    where (u.un = 'N' or c.licencia)
      and (c.alta is null or c.alta < v_ini)
      and not exists (select 1 from compras_u3m p where p.cli = c.cliente and p.un = u.un)
  ),
  ccc as (
    select ruta, un, mes, count(*) n from mv_ccc_cliente_mes
    where mes in (m, m_ant, m_aa)
    group by 1,2,3
  ),
  rutas as (select ruta from cart union select ruta from ccc where mes = m)
  select jsonb_object_agg(r.ruta, jsonb_build_object(
    'cartera', jsonb_build_object(
       'c', (select count(*) from cart c where c.ruta = r.ruta and c.licencia),
       'n', (select count(*) from cart c where c.ruta = r.ruta)),
    'ccc', case when hay_mes then jsonb_build_object(
       'c', coalesce((select n from ccc where ccc.ruta = r.ruta and un = 'C' and mes = m), 0),
       'n', coalesce((select n from ccc where ccc.ruta = r.ruta and un = 'N' and mes = m), 0)) end,
    'ma', jsonb_build_object(
       'c', coalesce((select n from ccc where ccc.ruta = r.ruta and un = 'C' and mes = m_ant), 0),
       'n', coalesce((select n from ccc where ccc.ruta = r.ruta and un = 'N' and mes = m_ant), 0)),
    'mmaa', jsonb_build_object(
       'c', coalesce((select n from ccc where ccc.ruta = r.ruta and un = 'C' and mes = m_aa), 0),
       'n', coalesce((select n from ccc where ccc.ruta = r.ruta and un = 'N' and mes = m_aa), 0)),
    'cnc_ids', jsonb_build_object(
       'c', coalesce((select jsonb_agg(cliente) from cnc where cnc.ruta = r.ruta and un = 'C'), '[]'),
       'n', coalesce((select jsonb_agg(cliente) from cnc where cnc.ruta = r.ruta and un = 'N'), '[]')),
    'recup', case when hay_mes then jsonb_build_object(
       'c', (select count(*) from cnc join compras_mes p on p.cli = cnc.cliente and p.un = cnc.un where cnc.ruta = r.ruta and cnc.un = 'C'),
       'n', (select count(*) from cnc join compras_mes p on p.cli = cnc.cliente and p.un = cnc.un where cnc.ruta = r.ruta and cnc.un = 'N'))
     end
  ))
  into res from rutas r;

  return jsonb_build_object(
    'mes', p_mes,
    'base_hasta', to_char(base_hasta, 'YYYY-MM'),
    'meses_faltantes', coalesce(to_jsonb(faltan), '[]'),
    'mes_en_base', hay_mes,
    'rutas', coalesce(res, '{}')
  );
end $$;
revoke all on function public.cobertura_historico(text) from public, anon;
grant execute on function public.cobertura_historico(text) to authenticated;

-- Refresco automático cada hora (pendiente de habilitar pg_cron):
-- create extension if not exists pg_cron;
-- select cron.schedule('refrescar_cobertura_historico', '7 * * * *', 'select public.refrescar_cobertura_historico()');
