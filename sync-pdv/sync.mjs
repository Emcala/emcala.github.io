// Sincroniza Firestore (clientes-potenciales-a2c65 / visitas) -> Supabase (Portal Surcala / noclientes_potenciales)
// Corre en GitHub Actions cada 30 min. Variables de entorno (secretos de GitHub):
//   FIREBASE_SERVICE_ACCOUNT   JSON completo de la cuenta de servicio de Firebase
//   SUPABASE_URL               https://tdwdqgtnyqnsigzhhxsl.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY  service_role key de Supabase (nunca va al front)

import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { createClient } from "@supabase/supabase-js";

const TABLA = "noclientes_potenciales";
const LOTE = 500;

// Normalización de nombres: clave = valor que llega desde Firestore, valor = forma que guardamos.
const NORMALIZAR = {
  "GARCIA MAIRA": "GARCIA MAYRA",
};

// Valores que la app usa como "sin dato".
const VACIOS = new Set(["", "—", "-", "."]);

function txt(v) {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return VACIOS.has(t) ? null : t;
}

function nombre(v) {
  const t = txt(v);
  return t ? (NORMALIZAR[t] ?? t) : null;
}

function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function mapear(doc) {
  const d = doc.data();
  const gps = d.gps ?? {};
  const lat = num(gps.lat);
  const lng = num(gps.lng);
  return {
    fila: {
      id: doc.id,
      local: txt(d.local),
      direccion: txt(d.direccion),
      encargado: txt(d.encargado),
      canal: txt(d.canal),
      motivo: txt(d.motivo),
      observaciones: txt(d.observaciones),
      promotor: nombre(d.promotor),
      supervisor: nombre(d.supervisor),
      lat,
      lng,
      precision_m: num(gps.precision),
      fecha_alta: d.timestamp?.toDate?.().toISOString() ?? null,
      visitado_mes: /^\d{4}-\d{2}$/.test(d.visitadoMes ?? "") ? d.visitadoMes : null,
      actualizado_firestore: doc.updateTime?.toDate().toISOString() ?? null,
    },
    sinCoordenadas: lat === null || lng === null,
  };
}

async function main() {
  const inicio = new Date().toISOString();

  const cuenta = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  initializeApp({ credential: cert(cuenta) });
  const fs = getFirestore();

  const supa = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });

  const snap = await fs.collection("visitas").get();

  const filas = [];
  let sinCoordenadas = 0;
  for (const doc of snap.docs) {
    const { fila, sinCoordenadas: falta } = mapear(doc);
    if (falta) {
      sinCoordenadas++;
      continue; // sin coordenadas no se puede ubicar en el mapa
    }
    filas.push({ ...fila, sincronizado_at: inicio });
  }

  // Protección: si Firestore trae bastante menos que lo que ya hay, no se borra nada.
  const { count: existentes, error: errCount } = await supa
    .from(TABLA)
    .select("id", { count: "exact", head: true });
  if (errCount) throw errCount;
  if (existentes && filas.length < existentes * 0.7) {
    throw new Error(
      `Abortado: Firestore trajo ${filas.length} filas y Supabase tiene ${existentes}. Revisar antes de sincronizar.`
    );
  }

  for (let i = 0; i < filas.length; i += LOTE) {
    const lote = filas.slice(i, i + LOTE);
    const { error } = await supa.from(TABLA).upsert(lote, { onConflict: "id" });
    if (error) throw error;
  }

  // Lo que no se tocó en esta corrida ya no existe en Firestore (o perdió coordenadas): se da de baja.
  const { error: errDel, count: borrados } = await supa
    .from(TABLA)
    .delete({ count: "exact" })
    .lt("sincronizado_at", inicio);
  if (errDel) throw errDel;

  console.log(
    JSON.stringify({
      inicio,
      leidos: snap.size,
      sincronizados: filas.length,
      sin_coordenadas: sinCoordenadas,
      borrados_obsoletos: borrados ?? 0,
    })
  );
}

main().catch((e) => {
  console.error("ERROR sincronizacion:", e.message ?? e);
  process.exit(1);
});
