-- Clientes de la cartera de una ruta (misma regla que cobertura_historico) para la ventana
-- "clientes sin compra" de Cobertura CVZA. compro = compra del mes en la base anual (null si el mes no está).
create or replace function public.cobertura_clientes_ruta(p_mes text, p_ruta text, p_un text default 'C')
returns jsonb
language plpgsql stable security definer
set search_path to 'public'
as $function$
declare
  m       date;
  corte   date;
  hay_mes boolean;
  res     jsonb;
begin
  if p_mes is null or p_mes !~ '^\d{4}-\d{2}$' then raise exception 'Mes inválido: %', p_mes; end if;
  if p_un is null or p_un not in ('C', 'N') then raise exception 'Unidad inválida: %', p_un; end if;
  m     := to_date(p_mes || '-01', 'YYYY-MM-DD');
  corte := least((m + interval '1 month')::date, current_date + 1);
  hay_mes := exists (select 1 from compras_cliente_mes c where c.mes = m);

  select jsonb_agg(jsonb_build_object(
    'cliente', c.cliente,
    'razon', c.datos->>'Razon social',
    'domicilio', c.datos->>'Domicilio',
    'localidad', c.datos->>'Descripcion localidad',
    'dias', c.dias_maestro,
    'compro', case when hay_mes then exists (
      select 1 from compras_cliente_mes p where p.mes = m and p.un = p_un and p.cli = c.cliente) end
  )) into res
  from maestro_clientes c
  where c.personal_comercial_codigo = p_ruta
    and coalesce(c.personal_comercial_codigo, '0') <> '0'
    and (p_un = 'N' or c.licencia_alcohol)
    and (c.alta_fecha is null or c.alta_fecha < corte)
    and (c.anulado_fecha is null or c.anulado_fecha >= corte)
    and (c.fv_anulado_fecha is null or c.fv_anulado_fecha >= corte);

  return coalesce(res, '[]');
end $function$;
revoke all on function public.cobertura_clientes_ruta(text, text, text) from public, anon;
grant execute on function public.cobertura_clientes_ruta(text, text, text) to authenticated;
