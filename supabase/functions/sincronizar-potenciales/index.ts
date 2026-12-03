// Edge Function: sincroniza Firestore (clientes-potenciales-a2c65 / visitas)
// -> Supabase (Portal Surcala / noclientes_potenciales).
// La invoca el botón "Sincronizar potenciales ahora" de Configuración (solo auditor activo).
// Secreto necesario en Supabase: FIREBASE_SERVICE_ACCOUNT (JSON de la cuenta de servicio).
// SUPABASE_URL, SUPABASE_ANON_KEY y SUPABASE_SERVICE_ROLE_KEY las inyecta Supabase.

import { createClient } from "npm:@supabase/supabase-js@2";

const TABLA = "noclientes_potenciales";
const COOLDOWN_MIN = 10;
const LOTE = 500;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });

// ── Normalización (misma regla que sync-pdv/sync.mjs) ──
const NORMALIZAR: Record<string, string> = { "GARCIA MAIRA": "GARCIA MAYRA" };
const VACIOS = new Set(["", "—", "-", "."]);

function txt(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return VACIOS.has(t) ? null : t;
}

function nombre(v: unknown): string | null {
  const t = txt(v);
  return t ? (NORMALIZAR[t] ?? t) : null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

// ── Firestore REST: valores tipados → JS ──
// deno-lint-ignore no-explicit-any
function valor(v: any): any {
  if (!v) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("doubleValue" in v) return v.doubleValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("timestampValue" in v) return v.timestampValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("nullValue" in v) return null;
  if ("mapValue" in v) {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v.mapValue.fields ?? {})) o[k] = valor(x);
    return o;
  }
  return null;
}

function b64url(data: Uint8Array | string): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

// Token de Google para Firestore a partir de la cuenta de servicio (JWT firmado con RS256)
// deno-lint-ignore no-explicit-any
async function tokenFirebase(sa: any): Promise<string> {
  const ahora = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token",
    iat: ahora,
    exp: ahora + 3600,
  }));
  const pem = String(sa.private_key).replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"],
  );
  const firma = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${header}.${claims}`)),
  );
  const assertion = `${header}.${claims}.${b64url(firma)}`;

  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("Firebase rechazó la autenticación. Revisá el secreto FIREBASE_SERVICE_ACCOUNT.");
  return j.access_token;
}

// deno-lint-ignore no-explicit-any
async function leerVisitas(token: string, projectId: string): Promise<any[]> {
  // deno-lint-ignore no-explicit-any
  const docs: any[] = [];
  let pageToken = "";
  do {
    const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/visitas?pageSize=300` +
      (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "");
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) throw new Error(`Firestore respondió ${r.status} al leer visitas.`);
    const j = await r.json();
    docs.push(...(j.documents ?? []));
    pageToken = j.nextPageToken ?? "";
  } while (pageToken);
  return docs;
}

// deno-lint-ignore no-explicit-any
function mapear(doc: any) {
  const f: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc.fields ?? {})) f[k] = valor(v);
  const gps = (f.gps ?? {}) as Record<string, unknown>;
  const lat = num(gps.lat);
  const lng = num(gps.lng);
  const visitado = typeof f.visitadoMes === "string" ? f.visitadoMes : "";
  return {
    sinCoordenadas: lat === null || lng === null,
    fila: {
      id: String(doc.name).split("/").pop(),
      local: txt(f.local),
      direccion: txt(f.direccion),
      encargado: txt(f.encargado),
      canal: txt(f.canal),
      motivo: txt(f.motivo),
      observaciones: txt(f.observaciones),
      promotor: nombre(f.promotor),
      supervisor: nombre(f.supervisor),
      lat,
      lng,
      precision_m: num(gps.precision),
      fecha_alta: typeof f.timestamp === "string" ? f.timestamp : null,
      visitado_mes: /^\d{4}-\d{2}$/.test(visitado) ? visitado : null,
      actualizado_firestore: doc.updateTime ?? null,
    },
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido." }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const auth = req.headers.get("Authorization") ?? "";

  // 1) Solo auditor activo. Se valida con el token del usuario, así RLS aplica.
  const usuario = createClient(url, anon, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false },
  });
  const { data: userData } = await usuario.auth.getUser();
  const uid = userData?.user?.id;
  if (!uid) return json({ error: "Sesión no válida. Volvé a entrar al portal." }, 401);

  const { data: perfil } = await usuario
    .from("perfiles").select("rol, activo").eq("id", uid).maybeSingle();
  if (!perfil || perfil.rol !== "auditor" || !perfil.activo) {
    return json({ error: "Solo un auditor activo puede sincronizar los potenciales." }, 403);
  }

  const admin = createClient(url, service, { auth: { persistSession: false } });

  // 2) Cooldown: cuenta solo las corridas exitosas
  const { data: ult } = await admin
    .from("sync_potenciales_log")
    .select("ejecutado_at")
    .eq("ok", true)
    .order("ejecutado_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (ult) {
    const minutos = (Date.now() - new Date(ult.ejecutado_at).getTime()) / 60000;
    if (minutos < COOLDOWN_MIN) {
      const espera = Math.ceil(COOLDOWN_MIN - minutos);
      return json({ error: `Ya se sincronizó hace poco. Esperá ${espera} min más.` }, 429);
    }
  }

  const inicio = new Date().toISOString();
  try {
    // 3) Leer Firestore
    const sa = JSON.parse(Deno.env.get("FIREBASE_SERVICE_ACCOUNT") ?? "{}");
    if (!sa.private_key || !sa.project_id) {
      throw new Error("Falta el secreto FIREBASE_SERVICE_ACCOUNT en Supabase.");
    }
    const token = await tokenFirebase(sa);
    const docs = await leerVisitas(token, sa.project_id);

    // deno-lint-ignore no-explicit-any
    const filas: any[] = [];
    let sinCoordenadas = 0;
    for (const d of docs) {
      const { fila, sinCoordenadas: falta } = mapear(d);
      if (falta) { sinCoordenadas++; continue; }
      filas.push({ ...fila, sincronizado_at: inicio });
    }

    // 4) Protección: si Firestore trae bastante menos, no se borra nada
    const { count: existentes, error: errC } = await admin
      .from(TABLA).select("id", { count: "exact", head: true });
    if (errC) throw errC;
    if (existentes && filas.length < existentes * 0.7) {
      throw new Error(`Abortado: Firestore trajo ${filas.length} registros y hay ${existentes} en la base. No se borró nada.`);
    }

    // 5) Upsert por lotes y baja de los que ya no existen
    for (let i = 0; i < filas.length; i += LOTE) {
      const { error } = await admin.from(TABLA).upsert(filas.slice(i, i + LOTE), { onConflict: "id" });
      if (error) throw error;
    }
    const { error: errD, count: borrados } = await admin
      .from(TABLA).delete({ count: "exact" }).lt("sincronizado_at", inicio);
    if (errD) throw errD;

    await admin.from("sync_potenciales_log").insert({
      usuario: uid, ejecutado_at: inicio, ok: true,
      leidos: docs.length, sincronizados: filas.length, borrados: borrados ?? 0,
    });

    return json({
      ok: true,
      leidos: docs.length,
      sincronizados: filas.length,
      sin_coordenadas: sinCoordenadas,
      borrados: borrados ?? 0,
      ejecutado_at: inicio,
    });
  } catch (e) {
    const msg = (e as Error).message ?? String(e);
    await admin.from("sync_potenciales_log").insert({
      usuario: uid, ejecutado_at: inicio, ok: false, error: msg,
    });
    return json({ error: msg }, 500);
  }
});
