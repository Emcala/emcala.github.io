-- =====================================================================
-- COBERTURA CVZA · cartera, CCC MA/MMAA, CNC U3M y recuperados desde Supabase (12-dic-2026)
-- Todo por CÓDIGO DE RUTA (vendedor) y NÚMERO DE CLIENTE, nunca por nombre.
--
-- Se calcula en el momento con:
--   maestro_clientes      -> cartera del mes (Alta fecha / Anulado fecha, en columnas generadas)
--   compras_cliente_mes   -> qué cliente compró en cada mes, por unidad y ruta (resumen de la base anual)
--
-- compras_cliente_mes se actualiza al cargar la base anual: analisis_anual_registrar_meses()
-- llama a actualizar_compras_mes() por cada mes cargado. No hay tareas programadas.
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

-- Columnas generadas: Postgres las calcula desde "datos" en cada carga del maestro (Cargas no cambia).
alter table public.maestro_clientes
  add column if not exists alta_fecha date generated always as (public.parse_fecha_mdy(datos->>'Alta fecha')) stored,
  add column if not exists anulado_fecha date generated always as (
    case when upper(coalesce(btrim(datos->>'Anulado'),'NO')) in ('SI','S','YES','TRUE','1')
         then coalesce(public.parse_fecha_mdy(datos->>'Anulado fecha'), date '1900-01-01') end) stored,
  add column if not exists licencia_alcohol boolean generated always as (upper(coalesce(btrim(datos->>'Licencia alcohol'),'')) = 'SI') stored,
  add column if not exists fv_anulada boolean generated always as (coalesce(lower(btrim(datos->>'Fuerza de venta 1 Anulado')),'no') = 'yes') stored,
  -- Fecha en que se anuló la fuerza de venta 1 (null = vigente): un cliente anulado en diciembre seguía vigente en noviembre.
  add column if not exists fv_anulado_fecha date generated always as (
    case when coalesce(lower(btrim(datos->>'Fuerza de venta 1 Anulado')),'no') = 'yes'
         then coalesce(public.parse_fecha_mdy(datos->>'Fuerza de venta 1 Fecha de anulacion'), date '1900-01-01') end) stored;

-- Resumen de la base anual: C = cerveza (CERVEZAS CMQ), N = NABS (UNG); solo HL > 0.
create table if not exists public.compras_cliente_mes (
  mes  date not null,
  un   char(1) not null,
  ruta text not null,   -- ruta de la venta (cod_s2)
  cli  text not null,
  primary key (mes, un, ruta, cli)
);
create index if not exists compras_cliente_mes_cli_idx on public.compras_cliente_mes (cli);
alter table public.compras_cliente_mes enable row level security;
revoke all on public.compras_cliente_mes from anon, authenticated;

-- Recalcula un mes del resumen (yr + nombre del mes, como en analisis_anual_ventas). ~5-15 s.
create or replace function public.actualizar_compras_mes(p_yr smallint, p_mes text)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  meses text[] := array['enero','febrero','marzo','abril','mayo','junio','julio','agosto',
                        'septiembre','octubre','noviembre','diciembre'];
  idx int := array_position(meses, lower(btrim(p_mes)));
  m date;
  n integer;
begin
  if idx is null then raise exception 'Mes inválido: %', p_mes; end if;
  m := make_date(p_yr, idx, 1);
  delete from compras_cliente_mes where mes = m;
  insert into compras_cliente_mes (mes, un, ruta, cli)
  select m, case when un = 'CERVEZAS CMQ' then 'C' else 'N' end, cod_s2, cli
  from analisis_anual_ventas
  where yr = p_yr and mes = p_mes
    and un in ('CERVEZAS CMQ','UNG') and hl > 0 and cli is not null and cod_s2 is not null
    and fecha >= m and fecha < (m + interval '1 month')
  group by 1, 2, 3, 4;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.actualizar_compras_mes(smallint, text) from public, anon, authenticated;

-- analisis_anual_registrar_meses() (carga de la base anual) llama a actualizar_compras_mes()
-- por cada mes cargado; con año completo borra antes el resumen de ese año. Timeout 300 s.

-- ---------------------------------------------------------------------
-- cobertura_historico('YYYY-MM') -> jsonb   (~0,1 s)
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

  select max(mes) into base_hasta from compras_cliente_mes;
  select array_agg(to_char(x, 'YYYY-MM') order by x) into faltan
  from generate_series(v_ini, m_ant, interval '1 month') x
  where not exists (select 1 from compras_cliente_mes c where c.mes = x::date);
  hay_mes := exists (select 1 from compras_cliente_mes c where c.mes = m);

  with cart as (       -- cartera al cierre del mes (hoy si es el mes en curso)
    select cliente, personal_comercial_codigo as ruta, licencia_alcohol as licencia, alta_fecha as alta
    from maestro_clientes
    where coalesce(personal_comercial_codigo,'0') <> '0'
      and (alta_fecha is null or alta_fecha < corte)
      and (anulado_fecha is null or anulado_fecha >= corte)
      and (fv_anulado_fecha is null or fv_anulado_fecha >= corte)
  ),
  compras_u3m as (select distinct cli, un from compras_cliente_mes where mes >= v_ini and mes < m),
  compras_mes as (select distinct cli, un from compras_cliente_mes where mes = m),
  cnc as (             -- en cartera desde antes de la ventana y sin compra de la unidad en los 3 meses
    select c.ruta, u.un, c.cliente
    from cart c
    cross join (values ('C'), ('N')) u(un)
    where (u.un = 'N' or c.licencia)
      and (c.alta is null or c.alta < v_ini)
      and not exists (select 1 from compras_u3m p where p.cli = c.cliente and p.un = u.un)
  ),
  a_cart as (
    select ruta, count(*) filter (where licencia) c, count(*) n from cart group by ruta
  ),
  a_ccc as (
    select ruta,
      count(*) filter (where mes = m     and un = 'C') c_m,  count(*) filter (where mes = m     and un = 'N') n_m,
      count(*) filter (where mes = m_ant and un = 'C') c_ma, count(*) filter (where mes = m_ant and un = 'N') n_ma,
      count(*) filter (where mes = m_aa  and un = 'C') c_aa, count(*) filter (where mes = m_aa  and un = 'N') n_aa
    from compras_cliente_mes where mes in (m, m_ant, m_aa) group by ruta
  ),
  a_cnc as (
    select ruta,
      coalesce(jsonb_agg(cliente) filter (where un = 'C'), '[]') ids_c,
      coalesce(jsonb_agg(cliente) filter (where un = 'N'), '[]') ids_n
    from cnc group by ruta
  ),
  a_rec as (
    select cnc.ruta, count(*) filter (where cnc.un = 'C') c, count(*) filter (where cnc.un = 'N') n
    from cnc join compras_mes p on p.cli = cnc.cliente and p.un = cnc.un group by cnc.ruta
  ),
  rutas as (select ruta from a_cart union select ruta from a_ccc where c_m + n_m > 0)
  select jsonb_object_agg(r.ruta, jsonb_build_object(
    'cartera', jsonb_build_object('c', coalesce(ca.c, 0), 'n', coalesce(ca.n, 0)),
    'ccc',     case when hay_mes then jsonb_build_object('c', coalesce(cc.c_m, 0), 'n', coalesce(cc.n_m, 0)) end,
    'ma',      jsonb_build_object('c', coalesce(cc.c_ma, 0), 'n', coalesce(cc.n_ma, 0)),
    'mmaa',    jsonb_build_object('c', coalesce(cc.c_aa, 0), 'n', coalesce(cc.n_aa, 0)),
    'cnc_ids', jsonb_build_object('c', coalesce(cn.ids_c, '[]'), 'n', coalesce(cn.ids_n, '[]')),
    'recup',   case when hay_mes then jsonb_build_object('c', coalesce(re.c, 0), 'n', coalesce(re.n, 0)) end
  ))
  into res
  from rutas r
  left join a_cart ca on ca.ruta = r.ruta
  left join a_ccc  cc on cc.ruta = r.ruta
  left join a_cnc  cn on cn.ruta = r.ruta
  left join a_rec  re on re.ruta = r.ruta;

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
